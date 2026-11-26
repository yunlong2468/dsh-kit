/**
 * Keep replaced history out of what the model can read back.
 *
 * An edit replaces a range on the *model-visible surface*; the durable log stays
 * append-only on purpose, because it is the audit trail. That leaves one gap:
 * the session-inspection tools read the log, so a model can resurrect the text a
 * replacement removed — and then answer from it as if the edit never happened.
 *
 * This module closes that gap at the tool boundary. After an inspection tool
 * runs, every JSON line whose `seq` no longer holds a surface node is dropped
 * from the result before the model sees it. Nothing is deleted from storage: the
 * transcript, the audit trail, and every other reader keep the full log.
 *
 * @module dsh-kit/message-edit/superseded
 */

/** Tools whose output is a view of the durable session log. */
const INSPECTION_TOOLS = new Set([
  'session_event_read',
  'session_event_search',
  'session_event_trace',
  'session_search',
  'session_trace',
  'session_send_message',
]);

/** Event types that can hold a surface node. */
const SURFACE_TYPES = new Set(['user/message', 'assistant/message', 'tool/result', 'system/message', 'developer/message']);

/**
 * The seqs a session's current surface no longer holds.
 *
 * The surface is authoritative for what the model may see, so it is also the
 * right answer for what a reopened log view must not hand back.
 * @param {any} session - live session.
 * @returns {Set<number>} superseded seqs.
 */
export function supersededSeqs(session) {
  /** @type {Set<number>} */
  const out = new Set();
  if (session === undefined || session === null) return out;
  try {
    const live = new Set();
    for (const node of session.surface?.nodes ?? []) live.add(Number(node));
    for (const event of session.snapshotEvents?.() ?? []) {
      if (!SURFACE_TYPES.has(event?.type)) continue;
      if (event.surfaceOp === undefined) continue;
      if (!live.has(Number(event.seq))) out.add(Number(event.seq));
    }
  } catch {
    /* an unreadable surface leaves the tool result untouched */
  }
  return out;
}

/**
 * Drop one JSON line when its seq left the surface.
 * @param {string} line - one line of tool output.
 * @param {ReadonlySet<number>} superseded - superseded seqs.
 * @returns {string | undefined} the line, or undefined when it must be dropped.
 */
function filterLine(line, superseded) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return line;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return line;
  }
  const seq = Number(parsed?.seq);
  return Number.isFinite(seq) && superseded.has(seq) ? undefined : line;
}

/**
 * Rewrite one text payload, dropping lines that describe a replaced event.
 * @param {string} text - tool output.
 * @param {ReadonlySet<number>} superseded - superseded seqs.
 * @returns {{ text: string, dropped: number }} rewritten payload and count.
 */
export function filterText(text, superseded) {
  if (superseded.size === 0) return { text, dropped: 0 };
  const lines = text.split('\n');
  const kept = [];
  let dropped = 0;
  for (const line of lines) {
    const next = filterLine(line, superseded);
    if (next === undefined) dropped += 1;
    else kept.push(next);
  }
  return { text: kept.join('\n'), dropped };
}

/**
 * Install the filter on the tool boundary.
 * @param {any} ctx - host plugin context.
 */
export function guardInspectionTools(ctx) {
  if (typeof ctx.on !== 'function') return;
  const trace = (entry) => {
    try {
      const { appendFileSync } = process.getBuiltinModule('node:fs');
      const { fileURLToPath } = process.getBuiltinModule('node:url');
      const log = fileURLToPath(new URL('../../debug.log', import.meta.url));
      appendFileSync(log, JSON.stringify({ at: Date.now(), kind: 'post-execute', ...entry }) + '\n');
    } catch {
      /* diagnostics are best-effort */
    }
  };
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    try {
      const name = String(exec?.name ?? '');
      if (!INSPECTION_TOOLS.has(name)) return decision;
      if (decision !== undefined && decision.kind === 'block') return decision;
      const sessionId = exec?.agent?.session?.id ?? exec?.agent?.sessionId;
      const session = sessionId === undefined ? undefined : ctx.get?.('sessions')?.get?.(sessionId);
      // Only this deployment's own mode. Other presets keep the shipped view of the
      // durable log — their sessions were never edited through this plugin, and a
      // filter that runs everywhere is exactly what a mode boundary must prevent.
      const preset = session === undefined
        ? undefined
        : (ctx.get?.('agentPresets')?.presetForSession?.(session) ?? session?.header?.agentPreset);
      if (preset !== 'strict') return decision;
      const superseded = supersededSeqs(session);
      trace({ tool: name, sessionId: String(sessionId ?? ''), superseded: superseded.size });
      if (superseded.size === 0) return decision;
      const base = decision?.kind === 'accept' && Array.isArray(decision.content)
        ? decision.content
        : result?.content;
      if (!Array.isArray(base)) return decision;
      let changed = 0;
      const content = base.map((block) => {
        if (block?.type !== 'text' || typeof block.text !== 'string') return block;
        const filtered = filterText(block.text, superseded);
        if (filtered.dropped === 0) return block;
        changed += filtered.dropped;
        return { ...block, text: filtered.text };
      });
      trace({ tool: name, dropped: changed });
      if (changed === 0) return decision;
      return { kind: 'accept', content };
    } catch {
      return decision;
    }
  });
}
