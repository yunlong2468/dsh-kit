/**
 * Host half of `dsh-plugin-message-edit`.
 *
 * Exposes the edit primitive in `./edit.js` through two faces:
 *
 * - **Model-facing tools** — `list_editable_messages` enumerates the editable
 *   user turns of the calling session with their surface seqs, and
 *   `edit_message` rewrites one and regenerates the answer from there.
 * - **Browser-facing route** — `POST /message-edit/edit` on the existing
 *   webserver, so the client half can drive the same primitive without a
 *   hand-written strict-codec Typert Remote contribution. The path avoids `/api`,
 *   which `dsh-client-connection` claims with its own prefix route.
 *
 * The browser half (`./client.js`) renders the inline edit affordance.
 *
 * @module dsh-plugin-message-edit
 */

import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineTool } from '@deepseek-ai/dsh-tools';
import {
  cancelActiveTurn,
  editUserMessage,
  listEditableMessages,
  messageText,
  regenerate,
} from './edit.js';
import { ROUTE_PATH, createEditRouteHandler } from './route.js';
import { ATTACHMENT_PATH, createAttachmentRouteHandler, isIssuedAttachment } from './attachment.js';
import { GUARD_RECORD_TYPE, PROBE_PATH, createGuardProbeHandler } from './probe.js';
import { guardInspectionTools } from './superseded.js';

/** Cordis plugin name. */
export const name = 'message-edit';

/**
 * Services this plugin consumes.
 *
 * Only `tools` is required, because the model-facing controls are this plugin's
 * core. `agents` and `webServer` are read lazily through `ctx.get` where they are
 * needed, so a surface that lacks either still activates the rest.
 */
export const inject = ['tools'];

/**
 * Resolve the agent that owns the calling execution.
 * @param exec - tool execution context.
 * @returns the owning agent.
 * @throws when the call has no agent, which makes the tool meaningless.
 */
function requireAgent(exec) {
  const agent = exec.agent;
  if (agent === undefined) {
    throw new Error('edit_message requires an owning agent session');
  }
  return agent;
}

/**
 * Mount the edit toolset on one context.
 * @param ctx - host plugin context.
 */
export function apply(ctx) {
  ctx.tools.register(
    defineTool({
      name: 'list_editable_messages',
      description:
        'List the user messages of this session that can be edited, oldest first, each with the surface seq to pass to edit_message and the text it currently holds. Use this before edit_message when the target seq is not already known.',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            messages: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  seq: { type: 'integer', required: true },
                  text: { type: 'string', required: true },
                  time: { type: 'integer', required: true },
                  shadows: { type: 'integer', required: true },
                },
              },
            },
          },
        },
        render: (_args, value) => {
          const rows = value.messages;
          if (rows.length === 0) {
            return [{ type: 'text', text: 'No editable user messages in this session.' }];
          }
          const lines = rows.map(
            (row) => `- seq ${String(row.seq)} (${String(row.shadows)} nodes follow): ${row.text}`,
          );
          return [
            {
              type: 'text',
              text: `Editable user messages, oldest first:\n${lines.join('\n')}`,
            },
          ];
        },
      },
      execute(args, exec) {
        const agent = requireAgent(exec);
        return Promise.resolve({
          messages: listEditableMessages(agent.session).map((entry) => ({
            seq: entry.seq,
            text: entry.text,
            time: entry.time,
            shadows: entry.shadows,
          })),
        });
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: 'edit_message',
      description:
        'Rewrite an already-sent user message and regenerate the answer. The message at the given surface seq is replaced by the corrected text, and every later message is removed from the model-visible history, so the model answers the corrected prompt afresh. The original text and the discarded answer stay in the durable log. Nothing is queued until the edit is accepted.',
      parameters: {
        seq: {
          type: 'integer',
          required: true,
          description:
            'Surface seq of the user message to rewrite, as reported by list_editable_messages.',
        },
        text: {
          type: 'string',
          required: true,
          description: 'The corrected message text, replacing the original.',
        },
        regenerate: {
          type: 'boolean',
          description:
            'Whether to answer the corrected message immediately (default true). Set false to rewrite history without starting a turn.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', required: true, enum: ['ok', 'refused'] },
            seq: { type: 'integer' },
            shadowed: { type: 'array', items: { type: 'integer' } },
            surfaceLength: { type: 'integer' },
            cancelledRunningTurn: { type: 'boolean' },
            regenerating: { type: 'boolean' },
            reason: { type: 'string' },
            detail: { type: 'string' },
          },
        },
        render: (_args, value) => {
          if (value.status === 'refused') {
            const detail = value.detail === undefined ? '' : ` (${value.detail})`;
            return [
              {
                type: 'text',
                text: `Message not edited: ${String(value.reason)}${detail}.`,
              },
            ];
          }
          const shadowed = value.shadowed ?? [];
          const stopped = value.cancelledRunningTurn === true ? ' Stopped the running turn.' : '';
          const regen =
            value.regenerating === true
              ? ' Regenerating the answer from the corrected message.'
              : ' History rewritten without starting a turn.';
          return [
            {
              type: 'text',
              text: `Replaced user message at seq ${String(value.seq)}; ${String(shadowed.length)} surface node(s) removed from history.${stopped}${regen}`,
            },
          ];
        },
      },
      execute(args, exec) {
        const agent = requireAgent(exec);
        const session = agent.session;

        const result = editUserMessage(session, args.seq, args.text);
        if (!result.ok) {
          return Promise.resolve({
            status: 'refused',
            reason: result.reason,
            ...(result.detail === undefined ? {} : { detail: result.detail }),
          });
        }

        const wantTurn = args.regenerate !== false;
        const cancelled = wantTurn ? cancelActiveTurn(agent) : false;
        if (wantTurn) regenerate(agent);

        return Promise.resolve({
          status: 'ok',
          seq: result.seq,
          shadowed: [...result.shadowed],
          surfaceLength: result.surfaceLength,
          cancelledRunningTurn: cancelled,
          regenerating: wantTurn,
        });
      },
    }),
  );

  mountRoute(ctx);
  // An edit changes what the model may see; reading the raw log must not undo it.
  guardInspectionTools(ctx);
}

export { editUserMessage, listEditableMessages, messageText, regenerate, cancelActiveTurn };

/**
 * Mount the browser-facing edit route when a web carrier is present.
 *
 * Kept separate from tool registration so a headless surface still gets the
 * model-facing tools, and a web surface additionally gets the HTTP channel the
 * client half needs.
 *
 * **The service is awaited, not sampled.** A first version read
 * `ctx.get('webServer')` once and gave up when it was undefined. That is a race, and
 * it lost: the plugin activates before the webserver does, so the route was never
 * registered. Nothing failed — the plugin reported `active`, the tools worked, and
 * the only symptom was the client's "save failed: network", because a fetch to an
 * unclaimed path fails before any HTTP response exists. A path with no route answers
 * exactly like a path that could not exist, so nothing in the host said which it was.
 *
 * `ctx.inject([...], callback)` is how the shipped plugins wait for an optional
 * service — `dsh-client-connection` mounts its `/api` transport the same way. It runs
 * the callback when the service arrives, and again if it is replaced, so the effect
 * it registers is scoped to the service's lifetime.
 *
 * @param {any} ctx - host plugin context.
 * @returns {void}
 */
function mountRoute(ctx) {
  // `ctx.logger` is a property facade, not a registered service: `ctx.get('logger')`
  // returns undefined. Optional chaining keeps a bare test context working.
  const logger = ctx.logger;

  // `ctx.inject` arrives with a real Cordis context. A hand-built stand-in may omit
  // it, and tools still register there, so the absence is reported rather than
  // thrown — but it is reported, because a silently unmounted route is the exact
  // failure this function was rewritten to remove.
  if (typeof ctx.inject !== 'function') {
    logger?.debug('message-edit: context has no inject; the browser route is not mounted');
    return;
  }

  ctx.inject(['webServer'], (webCtx) => {
    const webServer = webCtx.webServer ?? webCtx.get?.('webServer');
    if (webServer === undefined) {
      logger?.debug('message-edit: webServer resolved without a value; the browser route is not mounted');
      return;
    }

    const handler = createEditRouteHandler({
      // The handler outlives this callback, so it resolves its services through the
      // root context rather than the service-scoped one. Both are read per request,
      // because the session store arrives with the session plugin and may resolve
      // later than this mount — the same ordering trap that left the route unmounted
      // in the first place.
      resolveAgent: (sessionId) => ctx.get('agents')?.get(sessionId),
      resolveSessions: () => ctx.get('sessions'),
      // An edited message may only cite its own attachments or one this plugin's
      // upload route just issued; anything else is a refusal, not a silent drop.
      resolveIssued: (id) => isIssuedAttachment(id),
    });

    // Images and files for an edit: the browser posts raw bytes here and gets back the
    // durable content block the edited message should carry.
    const attachmentHandler = createAttachmentRouteHandler({
      resolveAttachments: () => ctx.get('attachments'),
    });
    webCtx.effect(
      () => webServer.register({
        kind: 'exact',
        path: ATTACHMENT_PATH,
        auth: 'anonymous',
        handler: attachmentHandler,
      }),
      'message-edit: attachment upload route',
    );

    webCtx.effect(
      // `auth: 'anonymous'` opts this route out of the webserver's own admission
      // gate, which 0.2.3 applies to every registered route: a route without an
      // explicit rule defaults to `required` and answers 503 when no authorizer
      // claims the request. This plugin's route sits outside the `/api` subtree
      // that `dsh-client-connection` guards, and carries its own guard instead
      // (the required `x-message-edit` header, which a cross-site form cannot
      // set), so the gate would reject exactly the requests that are already
      // checked here.
      () => webServer.register({ kind: 'exact', path: ROUTE_PATH, auth: 'anonymous', handler }),
      'message-edit: browser edit route',
    );
    logger?.debug('message-edit: browser route mounted at %s', ROUTE_PATH);

    // Diagnostic sink for the browser half.
    //
    // The desktop app has no reachable DevTools console in normal use, so a
    // browser-side fold problem cannot be diagnosed from the page. The client
    // POSTs one JSON line per decision here and this route appends it to a file
    // beside the package, which is readable from the host side.
    const debugLog = fileURLToPath(new URL('../../debug.log', import.meta.url));
    webCtx.effect(
      () => webServer.register({
        kind: 'exact',
        path: '/message-edit/debug',
        auth: 'anonymous',
        handler: (req, res) => {
          let body = '';
          req.on('data', (chunk) => { body += chunk; });
          req.on('end', () => {
            try {
              appendFileSync(debugLog, `${body}\n`);
            } catch {
              /* a full disk must not break the page */
            }
            res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'x-message-edit,content-type' });
            res.end();
          });
        },
      }),
      'message-edit: debug sink',
    );

    // Guard probe: append one refusal-reverse decision record on demand.
    //
    // The work-steps row only exists when the guard actually judges a reply, and
    // that happens on the model's terms — there is no way for a person to schedule
    // it. This route writes the same record the guard writes, so the row can be
    // exercised (and a broken row can be reproduced) with one request. The record is
    // log-only: it never reaches the model and carries `probe: true`.
    const guardProbe = createGuardProbeHandler({
      resolveSessions: () => ctx.get('sessions'),
      appendRecord: async (session, record) => {
        const sessionModule = await import('@deepseek-ai/dsh-session');
        sessionModule.appendPluginRecord(session, GUARD_RECORD_TYPE, record);
      },
    });
    webCtx.effect(
      () => webServer.register({
        kind: 'exact',
        path: PROBE_PATH,
        auth: 'anonymous',
        handler: guardProbe,
      }),
      'message-edit: guard probe route',
    );
  });
}
