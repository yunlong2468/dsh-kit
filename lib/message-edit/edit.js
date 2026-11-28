/**
 * Core "edit an already-sent user message and regenerate" operation.
 *
 * Mechanism: a Session's append-only log is overlaid by a *surface* — the ordered
 * set of nodes that project to LLM messages. `Session.append` accepts a
 * `surfaceOp` that either appends to the tail or **replaces an inclusive range
 * of existing surface nodes** with the new node. Replacement works by shadowing:
 * the replaced nodes stay in the durable log and simply stop projecting into
 * derived history.
 *
 * So editing an earlier user message is: append the corrected message carrying
 * `surfaceOp: { op: 'replace', startSeq: <that message>, endSeq: <surface tail> }`.
 * Everything from the edited message to the end of the conversation leaves the
 * model-visible history, and the corrected message takes its place.
 *
 * Invariants enforced by `Session.append` (see `dsh-session/lib/types/surface.js`)
 * that this module must satisfy:
 *
 * - `startSeq`/`endSeq` must be CURRENT surface nodes, with `startSeq` not after
 *   `endSeq`.
 * - `sourceEventSeqs` must cover EVERY shadowed surface node, and may reference
 *   only seqs strictly earlier than the new event.
 * - Only non-`assistant/message` events may carry `sourceEventSeqs`, so the
 *   replacement node is always a `user/message` here. Shadowing assistant
 *   messages is legal; the restriction is on the *replacement* citing sources.
 * - Surface node 0 holds the system prompt and may be rewritten only by a
 *   `system/message` over exactly that node, so it can never be edited here.
 *
 * Nothing is destroyed: the original message, the original answer, and every
 * tool call remain in the durable log and can be recovered by a later fold.
 *
 * This file is plain JavaScript on purpose — DSH loads plugin `lib/*.js`
 * directly, with no build step. Types live in JSDoc.
 *
 * @typedef {'no-agent' | 'not-on-surface' | 'not-user-message' | 'protected-head' | 'empty-text'} EditRefusal
 * @typedef {{ seq: number, type: string }} SurfaceNode
 * @typedef {{ seq: number, text: string, time: number, shadows: number }} EditableMessage
 * @typedef {{ ok: true, seq: number, shadowed: number[], surfaceLength: number, regenerating: boolean }
 *   | { ok: false, reason: EditRefusal, detail?: string }} EditResult
 *
 * @module dsh-plugin-message-edit/edit
 */

import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { SessionSeq } from '@deepseek-ai/dsh-session/types';

/** Plugin name recorded as the provenance of plugin-authored messages. */
export const PLUGIN_NAME = 'message-edit';

/**
 * Source stamped on the durable replacement message.
 *
 * Deliberately `kind: 'user'`, not `kind: 'plugin'`: the edited turn is a human
 * turn, so it must keep projecting as an ordinary user message in derived
 * history and keep rendering as a user bubble. A `plugin` source would present
 * it as injected context instead. No `rpcId` is minted, because this message is
 * not a prompt-RPC echo and must not join the client's echo dedupe.
 */
const DURABLE_SOURCE = { kind: 'user' };

/**
 * Whether one surface user message was written by the user.
 *
 * Only `kind: 'user'` qualifies. A session's surface also carries `user/message` events
 * that the harness injected: the clock (`time-context`), the working directory
 * (`runtime-context`), a skill catalog, a goal round, an approval answer, a subagent
 * report. They share the event type but are not the user's words, and rewriting one
 * replaces real context with prose. This plugin used to treat them all as editable.
 *
 * @param {any} event - the durable event behind a surface node.
 * @returns {boolean} true when the message came from the user.
 */
export function isUserAuthored(event) {
  return event?.data?.source?.kind === DURABLE_SOURCE.kind;
}

/**
 * Source stamped on the message that only exists to wake the driver.
 *
 * A third-party producer's kind is `plugin:<name>` in session format v4. The older
 * `{ kind: 'plugin', plugin: … }` wrapper is **retired**: v4's admission guard refuses
 * it outright — "format v4 message requires a producer-owned source kind" — and the
 * v3-to-v4 migration converts it by dropping the `plugin` field and prefixing the
 * name. Writing the converted shape directly is what keeps a session this plugin has
 * touched loadable.
 *
 * That failure only appears on reload, from the persistence path, which is why the
 * save itself looked like it had worked.
 */
// Distinct from the instruction this plugin writes, so the renderer can tell them
// apart: the instruction is shown, the wake row is hidden.
export const WAKE_SOURCE = { kind: `${'plugin'}:${PLUGIN_NAME}-wake` };

/**
 * Extract the plain text of a message's content blocks.
 * @param {any} message - message whose text blocks are joined.
 * @returns {string} concatenated text of every `text` block.
 */
export function messageText(message) {
  const content = message === null || message === undefined ? undefined : message.content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block !== null && typeof block === 'object' && block.type === 'text')
    .map((block) => block.text)
    .join('');
}

/**
 * Rewrite a user message and shadow everything the original produced.
 *
 * One `session.append` does the work: the corrected message replaces an inclusive range
 * of current surface nodes, so the answer it produced — and every tool call and result
 * after it — leaves the model-visible history. The events stay in the durable log, which
 * is what makes the original recoverable through a branch.
 *
 * Non-text blocks are carried over unless the caller supplies its own list: the editor
 * lets a person drop a screenshot or add another file, so the attachment set is part of
 * the edit rather than something the rewrite only preserves.
 *
 * @param {any} session - live session to rewrite.
 * @param {number} seq - surface seq of the user message to rewrite.
 * @param {string} text - the corrected text.
 * @param {{ attachments?: readonly any[], isAllowed?: (id: string) => boolean }} [options]
 *   `attachments` replaces the kept blocks; `isAllowed` gates an id that did not come
 *   from the original message (an upload this plugin issued).
 * @returns {{ ok: true, seq: number, shadowed: number[], surfaceLength: number,
 *   attachments: number, regenerating: boolean }
 *   | { ok: false, reason: string, detail?: string }} the rewrite, or why it was refused.
 */
export function editUserMessage(session, seq, text, options = {}) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { ok: false, reason: 'empty-text' };
  }
  if (session === null || session === undefined) {
    return { ok: false, reason: 'no-session' };
  }

  const surface = readSurface(session);
  const index = surface.findIndex((node) => node.seq === seq);
  if (index === -1) {
    return {
      ok: false,
      reason: 'not-on-surface',
      detail: `seq ${String(seq)} is not a current surface node`,
    };
  }

  // The type check runs before any head check: node 0 is always a `system/message`, so
  // naming it here produces the same refusal as any other non-user node.
  if (surface[index].type !== 'user/message') {
    return {
      ok: false,
      reason: 'not-user-message',
      detail: `surface node ${String(seq)} is "${surface[index].type}"`,
    };
  }

  // The event type alone is not enough: injected context arrives as `user/message` too.
  const authored = session.eventAt(seq);
  if (!isUserAuthored(authored)) {
    return {
      ok: false,
      reason: 'not-user-message',
      detail: `surface node ${String(seq)} was injected (${
        String(authored?.data?.source?.kind ?? 'unknown')
      }), not written by the user`,
    };
  }

  const shadowed = surface.slice(index).map((node) => node.seq);
  const startSeq = shadowed[0];
  const endSeq = shadowed[shadowed.length - 1];

  const original = session.eventAt(seq);
  const blocks = Array.isArray(original?.data?.content) ? original.data.content : [];
  const kept = blocks.filter(
    (block) => block !== null && typeof block === 'object' && block.type !== 'text',
  );

  // The editor may hand back its own attachment list (removals and additions). Those
  // ids are checked against the original message and against the uploads this plugin
  // issued, so a caller cannot cite an attachment it never sent.
  let chosen = kept;
  if (Array.isArray(options?.attachments)) {
    const originalIds = new Set(kept.map((block) => String(block?.attachment?.attachmentId ?? '')));
    const isAllowed = typeof options.isAllowed === 'function' ? options.isAllowed : () => false;
    /** @type {any[]} */
    const accepted = [];
    for (const block of options.attachments) {
      const type = block?.type;
      const id = block?.attachment?.attachmentId;
      if ((type !== 'image' && type !== 'file') || typeof id !== 'string' || id === '') {
        return { ok: false, reason: 'invalid-attachment', detail: `unsupported block: ${JSON.stringify(block)?.slice(0, 120)}` };
      }
      if (!originalIds.has(id) && isAllowed(id) !== true) {
        return { ok: false, reason: 'unknown-attachment', detail: `attachment ${id} was neither sent nor uploaded` };
      }
      accepted.push({ type, attachment: block.attachment });
    }
    chosen = accepted;
  }

  const event = session.append(
    'user/message',
    createUserMessage({ content: [{ type: 'text', text }, ...chosen], source: DURABLE_SOURCE }),
    {
      surfaceOp: { op: 'replace', startSeq: SessionSeq(startSeq), endSeq: SessionSeq(endSeq) },
      sourceEventSeqs: shadowed.map((shadowedSeq) => SessionSeq(shadowedSeq)),
    },
  );

  return {
    ok: true,
    seq: event.seq,
    shadowed,
    surfaceLength: session.surface.nodes.length,
    attachments: chosen.length,
    regenerating: false,
  };
}

/**
 * Read the current model-visible surface of a session.
 * @param {any} session - live session whose surface is read.
 * @returns {SurfaceNode[]} the surface nodes in model-visible order.
 */
function readSurface(session) {
  /** @type {SurfaceNode[]} */
  const out = [];
  for (const seq of session.surface.nodes) {
    const event = session.eventAt(seq);
    out.push({ seq, type: event === undefined ? 'unknown' : event.type });
  }
  return out;
}

/**
 * Queue the regeneration turn that answers the rewritten history.
 *
 * The durable replacement message is already on the surface by the time this runs, so
 * the wake message exists only to make the agent loop start a turn — the loop requires
 * pending inbox input, and an empty inbox does not wake it.
 *
 * **It therefore carries no content.** Two copies of the same text would otherwise be in
 * history: a real session showed the replacement and, one turn later, an appended
 * duplicate — which weights a directive twice. Empty content is safe because the
 * provider adapter drops it (`content.length === 0` for a user or assistant message is
 * skipped outright), so the model sees the rewritten history and nothing else. The
 * browser hides the row by its source.
 *
 * @param {any} agent - live agent whose session was just rewritten.
 * @returns {void}
 */
export function regenerate(agent) {
  agent.followup(createUserMessage({ content: [], source: WAKE_SOURCE }));
}

/**
 * Stop whatever the agent is currently doing so an edit can land cleanly.
 *
 * `keepInbox: true` preserves already-queued work; the cancelled turn ends
 * `interrupted`, and its surface nodes are shadowed by the edit anyway.
 *
 * @param {any} agent - live agent to quiesce.
 * @returns {boolean} whether a running turn was actually cancelled.
 */
export function cancelActiveTurn(agent) {
  if (agent.status !== 'running') return false;
  agent.cancel({ kind: 'user' }, { keepInbox: true });
  return true;
}

/**
 * Describe the editable user messages of a session, oldest first.
 *
 * The browser half uses this to decide which rows get an edit affordance and to
 * prefill the draft with the current text.
 *
 * @param {any} session - live session to inspect.
 * @returns {EditableMessage[]} one entry per surface user message that may be edited.
 */
export function listEditableMessages(session) {
  const surface = readSurface(session);
  /** @type {EditableMessage[]} */
  const out = [];
  for (let index = 0; index < surface.length; index += 1) {
    const node = surface[index];
    if (node.type !== 'user/message' || index === 0) continue;
    const event = session.eventAt(node.seq);
    if (!isUserAuthored(event)) continue;
    out.push({
      seq: node.seq,
      text: messageText(event === undefined ? undefined : event.data),
      time: event === undefined ? 0 : event.time,
      shadows: surface.length - index,
    });
  }
  return out;
}

/**
 * Name the branch that keeps a session's present state before it is edited.
 *
 * Deterministic, so editing the same message twice targets the same branch instead
 * of minting a second copy, and so a caller can predict the id without asking.
 *
 * @param {string} sessionId - the session being edited.
 * @param {number} seq - the message being edited.
 * @returns {string} the child session id.
 */
export function branchIdFor(sessionId, seq) {
  return `${sessionId}~edit-${String(seq)}`;
}

/**
 * Preserve the session's current state as a branch, so an edit can be undone.
 *
 * An edit is a `surfaceOp: replace`, which shadows everything from the edited message
 * to the surface tail. The shadowed events stay in the durable log, but the surface
 * no longer exposes them, so there is no way back through this session alone. Forking
 * **before** the edit is what makes the previous version reachable: the child gets a
 * copy of the prefix — the original question *and* the answer it produced — and lives
 * alongside the parent as an independent session.
 *
 * The store refuses a duplicate child id, so an existing branch is reported rather
 * than replaced; re-editing the same message must not silently discard the branch the
 * user might still want.
 *
 * @param {any} sessions - the session store, exposing `fork`.
 * @param {any} session - the session about to be edited.
 * @param {number} seq - the message about to be edited.
 * @returns {{ ok: true, branchId: string, created: boolean } | { ok: false, reason: string, detail?: string }}
 *   the branch, or why none could be made.
 */
export function preserveBranch(sessions, session, seq) {
  if (sessions === undefined || sessions === null || typeof sessions.fork !== 'function') {
    return { ok: false, reason: 'no-session-store' };
  }

  const branchId = branchIdFor(String(session.id), seq);
  try {
    if (typeof sessions.get === 'function' && sessions.get(branchId) !== undefined) {
      return { ok: true, branchId, created: false };
    }

    // The boundary is the session's last event, so the child holds everything up to
    // and including the answer that is about to be discarded. `session.seq` is one
    // past the last event.
    sessions.fork(session, session.seq - 1, branchId);
    return { ok: true, branchId, created: true };
  } catch (error) {
    return { ok: false, reason: 'fork-failed', detail: String(error?.message ?? error) };
  }
}
