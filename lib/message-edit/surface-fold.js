/**
 * Browser-side surface folding.
 *
 * ## Why this module exists
 *
 * The shipped browser Chat target **never folds the session surface**. Its
 * assembler (`dsh-client-ui-conversation`, `ConversationNodeAssembler.append`)
 * matches each incoming event against node Definitions and does no `surfaceOp`
 * bookkeeping, and its resync path (`replaceWindow`) re-matches *every* event in
 * the window. Worse, `dsh-client-ui-chat`'s `systemMessageDefinition.match`
 * claims any event with `surfaceOp !== 'append'` **before** checking the event
 * type, then declines to build a node — so a surface replacement is silently
 * swallowed and does not even reach the unknown-surface fallback.
 *
 * The consequence for an edited message is specific:
 *
 * - the original `user/message` (an append event) keeps its node and stays on
 *   screen,
 * - the replacement node is never rendered,
 * - the discarded answer keeps its node too,
 * - and a reconnect re-matches everything, so nothing "goes away" by itself.
 *
 * The raw facts are nevertheless available in the browser: every event in the
 * session window carries `surfaceOp` and `sourceEventSeqs`. So this module
 * reimplements the fold on the client — the same rule core applies, and the same
 * rule the (unused-by-the-UI) client `foldSurface` implements — and exposes the
 * two facts a renderer needs:
 *
 * 1. which seqs are **off the current surface** (shadowed by a later replace),
 * 2. for a shadowed seq, the **latest replacement text** that took its place.
 *
 * Nothing here mutates anything: it is a pure projection over an event list.
 *
 * @typedef {{ seq: number, type: string, data?: any, surfaceOp?: any, sourceEventSeqs?: any }} FoldEvent
 * @typedef {{ superseded: Set<number>, replaces: Map<number, FoldEvent>, ordered: FoldEvent[] }} SurfaceFold
 *
 * @module dsh-plugin-message-edit/surface-fold
 */

/**
 * Normalize either a raw `SessionEvent` or a `SessionEventLikeEntry` wrapper.
 * @param {any} entry - one window entry.
 * @returns {FoldEvent | undefined} the durable event, or undefined for transient chunks.
 */
function durableEventOf(entry) {
  if (entry === null || typeof entry !== 'object') return undefined;
  if (entry.type === 'transient') return undefined;
  if (entry.type === 'event') return entry.event ?? undefined;
  // A bare SessionEvent.
  return entry;
}

/**
 * Whether one event is a **user edit** rather than some other replacement.
 *
 * Not every replacement means "this message was edited". Context compaction also
 * replaces a surface range, with a `compact-checkpoint` message standing in for the span
 * it summarised. Its `sourceEventSeqs` cites what the summary was built from — hundreds
 * of events, many of which stay on the surface — so treating it as an edit marks rows
 * that are still visible as superseded and paints the whole checkpoint text over them.
 * On a real session that turned a user's own message into a twelve-thousand-character
 * summary carrying this plugin's "edited" badge.
 *
 * Only this plugin's own edits qualify: a `user/message` that replaces a range and was
 * authored by the user. Everything else — compaction, and whatever a later release adds —
 * is left alone, so an unrelated replacement can never rewrite a row.
 *
 * @param {FoldEvent} event - event to test.
 * @returns {boolean} true when the event is a user edit.
 */
function isUserEdit(event) {
  if (!isReplacement(event)) return false;
  if (event.type !== 'user/message') return false;
  return event.data?.source?.kind === 'user';
}

/**
 * Whether one event is a positional surface replacement.
 * @param {FoldEvent} event - event to test.
 * @returns {boolean} true when the event replaces a surface range.
 */
function isReplacement(event) {
  const op = event.surfaceOp;
  return op !== undefined && op !== null && op !== 'append';
}

/**
 * Read a `sourceEventSeqs` wire value as a flat list of seqs.
 *
 * The durable log may encode a dense range as `[start, end]` pairs rather than a
 * flat list, so both shapes are accepted.
 *
 * @param {any} value - the wire value.
 * @returns {number[]} every referenced seq, in the order encountered.
 */
function sourceSeqsOf(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (typeof item === 'number') {
      out.push(item);
      continue;
    }
    // A `[start, end]` range pair.
    if (Array.isArray(item) && item.length === 2 && typeof item[0] === 'number' && typeof item[1] === 'number') {
      for (let seq = item[0]; seq <= item[1]; seq += 1) out.push(seq);
    }
  }
  return out;
}

/**
 * Fold a session event window into client-visible surface facts.
 *
 * The fold is positional, matching the core rule: a replacement removes every
 * node currently between `startSeq` and `endSeq` inclusive, then takes the tail
 * position itself. Because a replacement may itself be replaced later, the
 * superseded set is keyed by the **original** seq, and `replaces` always points
 * at the newest replacement that still stands.
 *
 * @param {readonly any[]} entries - `SessionEventLikeEntry[]` or raw events.
 * @returns {SurfaceFold} superseded seqs, latest replacement per seq, and the ordered replacement events.
 */
export function foldSurfaceWindow(entries) {
  /** @type {Set<number>} */
  const superseded = new Set();
  /** @type {Map<number, FoldEvent>} */
  const replaces = new Map();
  /** @type {Map<number, FoldEvent>} */
  const edits = new Map();
  /** @type {FoldEvent[]} */
  const ordered = [];

  /** @type {FoldEvent[]} */
  const events = [];
  for (const entry of entries ?? []) {
    const event = durableEventOf(entry);
    if (event === undefined || typeof event.seq !== 'number') continue;
    events.push(event);
  }
  events.sort((left, right) => left.seq - right.seq);

  for (const event of events) {
    if (!isReplacement(event)) continue;
    const op = event.surfaceOp;
    // A replacement advertises a range. The fold does not use the range itself —
    // the citation is authoritative — but a replacement without one is malformed,
    // and refusing to treat it as a replacement is safer than guessing.
    const hasRange =
      typeof op.startSeq === 'number' && typeof op.endSeq === 'number';
    if (!hasRange) continue;

    ordered.push(event);

    // `sourceEventSeqs` is the authoritative set of what the replacement shadowed,
    // and it is the only input used here.
    //
    // An earlier version also marked every integer in `[startSeq, endSeq]`, "in case
    // the citation is partial". That is wrong, and measurably so. The declared range
    // spans a whole slice of the log while the citation lists the events the surface
    // actually held — 3452 of 4358 for one real replacement, because the rest are
    // chunks and step markers that were never surface nodes. Filling the range
    // therefore adds thousands of seqs that mean nothing, and on a real session it
    // added exactly one that mattered: a replacement node sitting inside a later
    // range, which the host keeps live and the fold was shadowing. The visible
    // result was a system prompt that disappeared from the browser's transcript.
    const cited = sourceSeqsOf(event.sourceEventSeqs);
    const authored = isUserEdit(event);
    for (const seq of cited) {
      if (seq === event.seq) continue;
      superseded.add(seq);
      replaces.set(seq, event);
      // Only an edit may rewrite what a row displays. A compaction checkpoint is a
      // replacement too, but its citations name everything the summary was built from —
      // including nodes that stay visible — so following it would paint the summary over
      // rows the user still sees, badged as edited.
      if (authored) edits.set(seq, event);
    }
  }

  return { superseded, replaces, edits, ordered };
}

/**
 * Plain text of a message event's content blocks.
 * @param {FoldEvent | undefined} event - the event to read.
 * @returns {string} concatenated text blocks, or an empty string.
 */
export function eventText(event) {
  const content = event?.data?.content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block !== null && typeof block === 'object' && block.type === 'text')
    .map((block) => block.text)
    .join('');
}

/**
 * Resolve one superseded seq to the newest replacement that still stands.
 *
 * Replacements chain: editing an already-edited message appends a replacement
 * that shadows the previous replacement, so a node may be separated from the
 * live text by several hops. Walk the chain, guarding against a malformed cycle.
 *
 * @param {SurfaceFold} fold - result of {@link foldSurfaceWindow}.
 * @param {number} seq - the node's seq.
 * @returns {FoldEvent | undefined} the newest replacement, or undefined when none.
 */
function resolveLatest(fold, seq) {
  let current = fold.replaces.get(seq);
  if (current === undefined) return undefined;

  const seen = new Set([seq]);
  while (current !== undefined && fold.superseded.has(current.seq)) {
    if (seen.has(current.seq)) break;
    seen.add(current.seq);
    const next = fold.edits.get(current.seq);
    if (next === undefined) break;
    current = next;
  }
  return current;
}

/**
 * The display facts for one user message node.
 *
 * An edited node is still rendered — the shipped engine cannot withdraw a
 * node — so it is rendered as the corrected text plus an "edited" marker,
 * which is what makes the browser transcript agree with the model's history.
 *
 * @param {SurfaceFold} fold - result of {@link foldSurfaceWindow}.
 * @param {number} seq - the node's seq.
 * @param {string} ownText - the node's own current text.
 * @returns {{ superseded: boolean, text: string, replacementSeq?: number }} display facts.
 */
export function userMessageDisplay(fold, seq, ownText) {
  // "Edited" means a user edit replaced this node — not merely that it left the surface.
  // Compaction removes nodes too, and a row that is not shown must never borrow a
  // summary's text or an editing badge.
  if (fold.edits === undefined || !fold.edits.has(seq)) {
    return { superseded: false, text: ownText };
  }
  const replacement = resolveLatest(fold, seq);
  const replacementSeq = replacement === undefined ? undefined : replacement.seq;
  const text = replacement === undefined ? ownText : eventText(replacement);
  return {
    superseded: true,
    text: text === '' ? ownText : text,
    ...(replacementSeq === undefined ? {} : { replacementSeq }),
  };
}
