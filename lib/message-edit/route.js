/**
 * Host-side HTTP control plane for the browser half.
 *
 * The browser cannot reach the host through Typert Remote without a hand-written
 * strict-codec contribution that the client plugin mounts itself. A plain route
 * on the existing webserver is far smaller and needs no codegen, so the browser
 * half talks to the edit primitive over `POST /message-edit/edit`.
 *
 * The handler is transport-shaped but dependency-free: it is handed a
 * `resolveSession` lookup and a JSON body, which keeps it testable without a
 * live Cordis tree.
 *
 * @module dsh-plugin-message-edit/route
 */

import { cancelActiveTurn, editUserMessage, listEditableMessages, preserveBranch, regenerate } from './edit.js';

/**
 * Route pathname.
 *
 * Deliberately NOT under `/api`. `dsh-client-connection` claims that whole
 * subtree with a `kind: 'prefix'` route that runs its own cookie check and only
 * then forwards to the RPC gateway, so anything registered beneath `/api` is
 * swallowed by that handler and never reaches its own route. Verified against the
 * running server: `/api/` answers 401 with no route-specific headers, while a
 * non-`/api` path reaches dispatch and answers 404.
 */
export const ROUTE_PATH = '/message-edit/edit';

/** Header a caller must send; see {@link isTrustedCaller}. */
export const CALLER_HEADER = 'x-message-edit';

/** Body size ceiling; the payload is one edited message. */
const MAX_BODY_BYTES = 256 * 1024;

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
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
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
 *
 * The route sits outside the browser-auth gate — `webServer.register` performs no
 * admission check, which is exactly why `dsh-client-connection` calls its own
 * `requestRejection` before dispatching. So the route needs a guard of its own.
 *
 * A header check, not an `Origin` check. Comparing `Origin` to `Host` assumes the
 * page's origin equals the server's, and that assumption cannot be verified from
 * inside the host: the desktop app registers a custom `dsh-app` scheme as a
 * "fetch scheme", so the window's origin may be neither `http://127.0.0.1:PORT`
 * nor anything a `Host` comparison would accept.
 *
 * Requiring a custom header defends without that assumption:
 *
 * - A cross-site HTML form can only send a simple request, and cannot set a
 *   custom header, so it is rejected before any session is touched.
 * - A cross-site `fetch` that does set the header triggers a CORS preflight; no
 *   preflight response is configured, so the real request never fires.
 * - The application's own page sets the header and is unaffected.
 *
 * This is the standard double-submit-free CSRF shape for a JSON endpoint, and it
 * holds whether the caller is same-origin or not.
 *
 * @param {import('node:http').IncomingMessage} req - request to judge.
 * @returns {boolean} true when the request may proceed.
 */
function isTrustedCaller(req) {
  const value = req.headers[CALLER_HEADER];
  // A non-empty string, not merely present: node lowercases and forwards header
  // values verbatim, so an empty value is a caller that did not set it.
  return typeof value === 'string' && value.length > 0;
}

/**
 * Build the request handler for the edit route.
 *
 * @param {object} deps - host lookups the handler needs.
 * @param {(sessionId: string) => any} deps.resolveAgent - live agent by session id, or undefined.
 * @param {() => any} [deps.resolveSessions] - the session store, used to fork the branch
 *   that preserves the version being replaced. Omitted on a surface without one, in
 *   which case the edit still applies but leaves no way back.
 * @param {(id: string) => boolean} [deps.resolveIssued] - whether an attachment id came
 *   from this plugin's upload route. Omitted means an edit may only keep the message's
 *   own attachments.
 * @returns {(req: any, res: any) => Promise<void>} the route handler.
 */
export function createEditRouteHandler({ resolveAgent, resolveSessions, resolveIssued }) {
  return async function handleEditRoute(req, res) {
    try {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, reason: 'method-not-allowed' });
        return;
      }

      if (!isTrustedCaller(req)) {
        sendJson(res, 403, { ok: false, reason: 'untrusted-caller' });
        return;
      }

      let body;
      try {
        body = JSON.parse(await readBody(req));
      } catch (error) {
        sendJson(res, 400, { ok: false, reason: 'invalid-json', detail: String(error) });
        return;
      }

      const sessionId = body?.sessionId;
      if (typeof sessionId !== 'string' || sessionId === '') {
        sendJson(res, 400, { ok: false, reason: 'missing-session-id' });
        return;
      }

      const agent = resolveAgent(sessionId);
      if (agent === undefined) {
        sendJson(res, 404, { ok: false, reason: 'no-agent' });
        return;
      }

      // Listing is the browser's way to learn the editable seqs and current text.
      if (body?.action === 'list') {
        sendJson(res, 200, { ok: true, messages: listEditableMessages(agent.session) });
        return;
      }

      const seq = body?.seq;
      if (typeof seq !== 'number' || !Number.isSafeInteger(seq)) {
        sendJson(res, 400, { ok: false, reason: 'invalid-seq' });
        return;
      }

      // Fork BEFORE the edit, so the version being replaced stays reachable as a
      // sibling session. Doing it afterwards would copy the edit's own replacement
      // and preserve nothing. A failure here is reported but does not block the edit:
      // losing the way back is worse than losing the edit, but refusing to edit at all
      // would be worse still.
      const branch = body?.keepBranch === false
        ? { ok: false, reason: 'declined' }
        : preserveBranch(
            typeof resolveSessions === 'function' ? resolveSessions() : undefined,
            agent.session,
            seq,
          );

      const result = editUserMessage(agent.session, seq, body?.text, {
        attachments: body?.attachments,
        isAllowed: (id) => (typeof resolveIssued === 'function' ? resolveIssued(id) : false),
      });
      if (!result.ok) {
        // 409: the request was well-formed but the session state refused it.
        sendJson(res, 409, { ok: false, reason: result.reason, detail: result.detail });
        return;
      }

      const wantTurn = body?.regenerate !== false;
      const cancelled = wantTurn ? cancelActiveTurn(agent) : false;
      if (wantTurn) regenerate(agent);

      sendJson(res, 200, {
        ok: true,
        seq: result.seq,
        shadowed: result.shadowed,
        surfaceLength: result.surfaceLength,
        cancelledRunningTurn: cancelled,
        regenerating: wantTurn,
        ...(branch.ok ? { branchId: branch.branchId, branchCreated: branch.created } : { branchReason: branch.reason }),
      });
    } catch (error) {
      // The handler owns the full response lifecycle, so it must never throw out.
      try {
        sendJson(res, 500, { ok: false, reason: 'internal', detail: String(error) });
      } catch {
        /* response already gone */
      }
    }
  };
}
