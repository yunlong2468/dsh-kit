/**
 * Guard-probe route for the strict kit.
 *
 * The work-steps row the refusal guard produces only appears when the guard
 * actually judges a reply — that is the model's decision, not something a person
 * can schedule. This route appends the same session record the guard writes, so
 * the row can be exercised on demand, and a broken row can be reproduced without
 * hunting for a session that happens to contain one.
 *
 * The record is log-only: it never reaches the model, costs no tokens, and carries
 * `probe: true` so a probe is distinguishable from a real decision in the log.
 *
 * Kept beside `route.js` rather than inside `index.js` so the request contract can
 * be tested without a live webserver or the tool graph.
 *
 * @module dsh-kit/message-edit/probe
 */

/** Session record type the refusal guard writes, and the type this route appends. */
export const GUARD_RECORD_TYPE = 'plugin:dsh-kit/refusal-reverse';

/** Route path, outside `/api` for the same reason the edit route is. */
export const PROBE_PATH = '/message-edit/guard-probe';

/** Header the host requires; a cross-site form cannot set a custom header. */
const CALLER_HEADER = 'x-message-edit';

/**
 * Build the probe request handler.
 *
 * @param {object} deps - host services this handler needs.
 * @param {() => any} deps.resolveSessions - reads the session store per request.
 * @param {(session: any, record: object) => Promise<void> | void} deps.appendRecord - writes the record.
 * @returns {(req: any, res: any) => void} the request handler.
 */
export function createGuardProbeHandler({ resolveSessions, appendRecord }) {
  return (req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      /**
       * @param {number} status - HTTP status.
       * @param {object} payload - JSON reply.
       */
      const reply = (status, payload) => {
        res.writeHead(status, {
          'content-type': 'application/json',
          'access-control-allow-origin': '*',
          'access-control-allow-headers': 'x-message-edit,content-type',
        });
        res.end(JSON.stringify(payload));
      };
      if (req.headers?.[CALLER_HEADER] !== '1') {
        reply(403, { ok: false, why: `missing ${CALLER_HEADER}` });
        return;
      }
      void (async () => {
        try {
          const parsed = body.trim() === '' ? {} : JSON.parse(body);
          const sessions = resolveSessions();
          const requested = typeof parsed.sessionId === 'string' ? parsed.sessionId : undefined;
          const session = requested !== undefined
            ? sessions?.get?.(requested)
            : (sessions?.list?.() ?? []).reduce(
              (best, candidate) => (best === undefined || candidate.seq > best.seq ? candidate : best),
              undefined,
            );
          if (session === undefined || session === null) throw new Error('no live session');
          const record = {
            at: Date.now(),
            event: parsed.event === 'discard'
              ? 'discard'
              : parsed.event === 'exhausted' ? 'exhausted' : 'delivered',
            attempt: Number.isSafeInteger(parsed.attempt) && parsed.attempt > 0 ? parsed.attempt : 1,
            strategy: typeof parsed.strategy === 'string' ? parsed.strategy : 'reframe',
            hits: ['probe'],
            probe: true,
          };
          await appendRecord(session, record);
          reply(200, { ok: true, sessionId: session.id, seq: session.seq, record });
        } catch (error) {
          reply(500, { ok: false, why: String(error?.message ?? error) });
        }
      })();
    });
  };
}
