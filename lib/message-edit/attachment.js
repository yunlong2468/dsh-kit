/**
 * The attachment upload route for edited messages.
 *
 * The edit affordance started text-only: the rewrite carried the original message's
 * image and file blocks over, so fixing a typo never dropped a screenshot — but there
 * was no way to **change** the set: remove one picture, add another file. That needs a
 * channel that can turn browser bytes into a durable attachment reference, because a
 * `user/message` block cites `attachmentId`, not base64.
 *
 * So this route exists for one job: `POST` raw bytes, get back the exact content block
 * the edited message should carry. The edit route then accepts those blocks and refuses
 * any id this plugin did not issue (see `editUserMessage`'s `isAllowed`).
 *
 * Wire contract:
 *
 *   POST /message-edit/attachment
 *   x-message-edit: 1                      (the same CSRF header as the other routes)
 *   x-attachment-kind: image | file
 *   x-attachment-name: <encodeURIComponent(file name)>
 *   content-type: <media type, e.g. image/png>
 *   body: the raw bytes
 *
 *   → 200 { ok: true, block: { type: 'image'|'file', attachment: <ref> } }
 *
 * @module dsh-kit/message-edit/attachment
 */

import { Buffer } from 'node:buffer';

/** Route path, beside the edit route and outside `/api` for the same reason. */
export const ATTACHMENT_PATH = '/message-edit/attachment';

/** Header every mutating route requires. */
const CALLER_HEADER = 'x-message-edit';

/** Largest upload this route accepts. Images are additionally held to the service's own cap. */
const MAX_UPLOAD_BYTES = 16 * 1024 * 1024;

/** Media types the durable image path accepts. */
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/**
 * Attachment ids this process issued through {@link createAttachmentRouteHandler}.
 *
 * The edit route consults this set: a block may cite the message's own attachment or one
 * of these, never a name the browser made up.
 */
const issued = new Set();

/**
 * Whether one attachment id came from this plugin's upload route.
 * @param {string} id - attachment id.
 * @returns {boolean} true when this plugin issued it.
 */
export function isIssuedAttachment(id) {
  return issued.has(String(id));
}

/**
 * Forget every issued id (tests, and a plugin unmount that outlives its uploads).
 * @returns {void}
 */
export function resetIssuedAttachments() {
  issued.clear();
}

/**
 * Read one request body into a buffer, refusing anything over the cap.
 * @param {any} req - request.
 * @returns {Promise<Buffer>} the bytes.
 */
function readBytes(req) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_UPLOAD_BYTES) {
        reject(new Error(`upload exceeds ${String(MAX_UPLOAD_BYTES)} bytes`));
        req.destroy?.();
        return;
      }
      chunks.push(Buffer.from(chunk));
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', (error) => reject(error));
  });
}

/**
 * Write one JSON response.
 * @param {any} res - response.
 * @param {number} status - HTTP status.
 * @param {unknown} payload - JSON body.
 * @returns {void}
 */
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'x-message-edit,x-attachment-kind,x-attachment-name,content-type',
  });
  res.end(body);
}

/**
 * Build the upload handler.
 *
 * @param {object} deps - host lookups.
 * @param {() => any} deps.resolveAttachments - the attachment store, read per request
 *   (it mounts after this plugin on some surfaces).
 * @returns {(req: any, res: any) => Promise<void>} the route handler.
 */
export function createAttachmentRouteHandler({ resolveAttachments }) {
  return async function handleAttachmentRoute(req, res) {
    try {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, reason: 'method-not-allowed' });
        return;
      }
      if (typeof req.headers[CALLER_HEADER] !== 'string' || req.headers[CALLER_HEADER] === '') {
        sendJson(res, 403, { ok: false, reason: 'untrusted-caller' });
        return;
      }
      const store = resolveAttachments();
      if (store === undefined || store === null) {
        sendJson(res, 503, { ok: false, reason: 'no-attachment-store' });
        return;
      }

      const kind = req.headers['x-attachment-kind'] === 'file' ? 'file' : 'image';
      const mediaType = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      const rawName = req.headers['x-attachment-name'];
      let name = '';
      try {
        name = typeof rawName === 'string' ? decodeURIComponent(rawName) : '';
      } catch {
        name = '';
      }

      const bytes = await readBytes(req);
      if (bytes.length === 0) {
        sendJson(res, 400, { ok: false, reason: 'empty-body' });
        return;
      }

      if (kind === 'image') {
        if (!IMAGE_TYPES.has(mediaType)) {
          sendJson(res, 415, { ok: false, reason: 'unsupported-image-type', detail: mediaType });
          return;
        }
        const limits = store.imageLimits ?? {};
        if (typeof limits.maxImageBytes === 'number' && bytes.length > limits.maxImageBytes) {
          sendJson(res, 413, { ok: false, reason: 'image-too-large', detail: `${String(bytes.length)} > ${String(limits.maxImageBytes)}` });
          return;
        }
        const ref = await store.saveImage({
          data: new Uint8Array(bytes),
          mediaType,
          ...(name === '' ? {} : { name }),
        });
        issued.add(String(ref.attachmentId));
        sendJson(res, 200, { ok: true, block: { type: 'image', attachment: ref } });
        return;
      }

      const ref = await store.saveFile({
        data: new Uint8Array(bytes),
        ...(name === '' ? {} : { name }),
      });
      issued.add(String(ref.attachmentId));
      sendJson(res, 200, { ok: true, block: { type: 'file', attachment: ref } });
    } catch (error) {
      try {
        sendJson(res, 500, { ok: false, reason: 'internal', detail: String(error?.message ?? error) });
      } catch {
        /* the response is already gone */
      }
    }
  };
}
