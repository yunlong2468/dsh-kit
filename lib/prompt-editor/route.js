/**
 * `POST /prompt-edit/preset` — read and write one preset's editable prompt.
 *
 * The route sits outside `/api`, so `webServer.register` performs no admission check. It
 * therefore guards itself exactly like the message-edit route: POST only, plus a custom
 * header a cross-site form cannot set and a cross-site `fetch` would have to preflight.
 * See `dsh-plugin-message-edit/lib/route.js` for the full reasoning behind the header
 * rather than an `Origin` comparison — the desktop window's origin is a custom scheme, so
 * a `Host` comparison cannot be verified from inside the host.
 *
 * The handler is built from injected dependencies rather than importing the store, so a
 * test can drive every branch with a fake and no filesystem.
 *
 * @module dsh-plugin-prompt-editor/route
 */

/** Path the browser half posts to. */
export const ROUTE_PATH = '/prompt-edit/preset';

/** Header a caller must send; see {@link isTrustedCaller}. */
export const CALLER_HEADER = 'x-prompt-edit';

/** Body ceiling. Two 16 KiB fields plus JSON framing fits with room to spare. */
const MAX_BODY_BYTES = 64 * 1024;

/**
 * Read one request body as UTF-8 text.
 * @param {import('node:http').IncomingMessage} req - request whose body is read.
 * @returns {Promise<string>} the decoded body.
 * @throws when the body exceeds {@link MAX_BODY_BYTES}.
 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) {
        // Already refused: keep draining so the client finishes sending. Destroying the
        // request mid-body tripped a libuv assertion on Windows (`UV_HANDLE_CLOSING`),
        // which takes the host down over a payload that should only be refused.
        return;
      }
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        settled = true;
        chunks.length = 0;
        reject(new Error('request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

/**
 * Write one JSON response.
 * @param {import('node:http').ServerResponse} res - response to complete.
 * @param {number} status - HTTP status code.
 * @param {unknown} payload - JSON-serializable body.
 * @returns {void}
 */
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * Whether a request comes from the application's own page.
 * @param {import('node:http').IncomingMessage} req - request to judge.
 * @returns {boolean} true when the request may proceed.
 */
function isTrustedCaller(req) {
  const value = req.headers[CALLER_HEADER];
  return typeof value === 'string' && value.length > 0;
}

/**
 * Build the route handler.
 *
 * @param {object} deps - what the handler needs.
 * @param {any} deps.store - the store module: `readStore`, `writeStore`, `resetStore`,
 *   `defaultsFor`, `EDITABLE_PRESETS`, `DEFAULT_PRESET`.
 * @param {() => boolean | undefined} [deps.applied] - whether the mounted preset actually
 *   uses the editable persona row. Reported to the page so it can warn instead of
 *   silently doing nothing.
 * @param {any} [deps.history] - the snapshot module: `snapshot`, `list`, `read`. Optional,
 *   so a host without it (or a test driving only the store) still serves every original
 *   action; the history actions then answer `no-history` instead of failing the request.
 * @param {() => string | undefined} [deps.presetName] - the preset's declared display name.
 *   The page gates its surfaces on the session's preset and can only read that name from the
 *   rendered label, so the authoritative spelling comes from here.
 * @returns {(req: any, res: any) => Promise<void>} the handler.
 */
export function createPromptRouteHandler({ store, applied, history, presetName }) {
  /**
   * Whether one preset id may be addressed.
   * @param {string} preset - candidate id.
   * @returns {boolean} true when editable.
   */
  const isEditable = (preset) => store.EDITABLE_PRESETS.includes(preset);

  /**
   * Best-effort flag: an exception here must not fail the request.
   * @returns {boolean | undefined} whether the preset consumes the store.
   */
  const appliedFlag = () => {
    try {
      return applied?.();
    } catch {
      return undefined;
    }
  };

  /**
   * The full picture for one preset: effective text, shipped fallback, and origin.
   * @param {string} preset - preset id.
   * @returns {object} a response body.
   */
  const snapshot = (preset) => {
    const effective = store.readStore(preset);
    let declaredName;
    try {
      declaredName = presetName?.();
    } catch {
      declaredName = undefined;
    }
    return {
      ok: true,
      preset,
      prefix: effective.prefix,
      suffix: effective.suffix,
      defaults: store.defaultsFor(preset),
      source: effective.source,
      ...(effective.updatedAt === undefined ? {} : { updatedAt: effective.updatedAt }),
      ...(typeof declaredName === 'string' && declaredName !== '' ? { presetName: declaredName } : {}),
      path: effective.path,
      applied: appliedFlag(),
    };
  };

  return async function handlePromptRoute(req, res) {
    try {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, reason: 'method-not-allowed' });
        return;
      }
      if (!isTrustedCaller(req)) {
        sendJson(res, 403, { ok: false, reason: 'untrusted-caller' });
        return;
      }

      let raw;
      try {
        raw = await readBody(req);
      } catch (error) {
        // Too large is a distinct answer from malformed: the caller sent something, and
        // needs to know the request was refused as a whole rather than re-sent unchanged.
        const tooLarge = String(error?.message ?? '').includes('too large');
        sendJson(res, tooLarge ? 413 : 400, {
          ok: false,
          reason: tooLarge ? 'body-too-large' : 'body-unreadable',
          detail: String(error?.message ?? error),
        });
        return;
      }

      let body;
      try {
        body = JSON.parse(raw);
      } catch (error) {
        sendJson(res, 400, { ok: false, reason: 'invalid-json', detail: String(error?.message ?? error) });
        return;
      }

      const preset = typeof body?.preset === 'string' && body.preset !== '' ? body.preset : store.DEFAULT_PRESET;
      if (!isEditable(preset)) {
        sendJson(res, 400, { ok: false, reason: 'unknown-preset', detail: preset });
        return;
      }

      // Diagnostic: the browser half reports how far its `apply` got. See
      // `store.appendProbe` for why this exists and why it never throws.
      if (body?.action === 'probe') {
        const stage = typeof body?.stage === 'string' ? body.stage : 'unspecified';
        const detail = typeof body?.detail === 'string' ? body.detail : undefined;
        store.appendProbe?.(stage, detail);
        sendJson(res, 200, { ok: true, probe: true });
        return;
      }

      if (body?.action === 'read') {
        sendJson(res, 200, snapshot(preset));
        return;
      }

      if (body?.action === 'write') {
        // Keep the text that is about to be replaced. Snapshotting is best-effort by
        // contract: a failure here must not refuse the save the caller asked for.
        const before = store.readStore(preset);
        if (before.source === 'store') history?.snapshot?.(preset, before, 'save');
        const written = store.writeStore(preset, { prefix: body?.prefix, suffix: body?.suffix });
        if (written.ok !== true) {
          // `write-failed` is the environment's problem (disk, permissions) and gets a
          // 500; a rejected draft is the caller's and gets a 400.
          sendJson(res, written.reason === 'write-failed' ? 500 : 400, written);
          return;
        }
        sendJson(res, 200, snapshot(preset));
        return;
      }

      if (body?.action === 'reset') {
        const before = store.readStore(preset);
        if (before.source === 'store') history?.snapshot?.(preset, before, 'reset');
        const reset = store.resetStore(preset);
        sendJson(res, 200, { ...snapshot(preset), removed: reset.removed === true });
        return;
      }

      // ── snapshots ──────────────────────────────────────────────────────
      // The page's only recovery path used to be 「恢复默认」, which discards the person's
      // own text. These three actions let it offer "the version before this one" instead.
      if (body?.action === 'history-list') {
        if (history === undefined) {
          sendJson(res, 501, { ok: false, reason: 'no-history', detail: 'this host has no snapshot module' });
          return;
        }
        sendJson(res, 200, { ok: true, preset, items: history.list(preset) });
        return;
      }

      if (body?.action === 'history-read') {
        const entry = history?.read?.(preset, body?.name);
        if (entry === undefined) {
          sendJson(res, 404, { ok: false, reason: 'no-such-snapshot', detail: String(body?.name ?? '') });
          return;
        }
        sendJson(res, 200, { ok: true, preset, name: String(body.name), ...entry });
        return;
      }

      if (body?.action === 'history-restore') {
        const entry = history?.read?.(preset, body?.name);
        if (entry === undefined) {
          sendJson(res, 404, { ok: false, reason: 'no-such-snapshot', detail: String(body?.name ?? '') });
          return;
        }
        // The restore is itself undoable: the current text becomes a snapshot first.
        const before = store.readStore(preset);
        if (before.source === 'store') history.snapshot(preset, before, 'restore');
        const written = store.writeStore(preset, { prefix: entry.prefix, suffix: entry.suffix });
        if (written.ok !== true) {
          sendJson(res, written.reason === 'write-failed' ? 500 : 400, written);
          return;
        }
        sendJson(res, 200, { ...snapshot(preset), restored: String(body.name) });
        return;
      }

      sendJson(res, 400, { ok: false, reason: 'unknown-action', detail: String(body?.action ?? '') });
    } catch (error) {
      // A throw here would leave the socket open with no response, which the page would
      // see as a network failure with no explanation.
      try {
        sendJson(res, 500, { ok: false, reason: 'handler-failed', detail: String(error?.message ?? error) });
      } catch {
        /* response already started */
      }
    }
  };
}
