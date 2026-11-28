/**
 * Mute the harness-development context inside one agent preset.
 *
 * The Web bundle mounts `@deepseek-ai/dsh-harness-dev-context` at the profile root.
 * That row tells every agent where the DeepSeek Harness checkout lives, that it is
 * talking through the Harness Web GUI, and which URL serves it — as two prompt
 * sections plus two runtime-context rows. It is useful when the agent is working on
 * the harness itself, and it is noise when the agent is doing the user's work: the
 * model starts every turn knowing it is inside a development environment and frames
 * its answers that way.
 *
 * This row silences it for the presets that add it, and only for them:
 *
 *   - `systemPrompt.section()` and `systemPrompt.context()` are name-keyed per scope,
 *     and assembly visits outer scopes first with later registrations replacing the
 *     effective definition (`dsh-system-prompt/src/index.ts`, `assemble()`), so an
 *     agent-scope registration under the same name wins over the profile row;
 *   - the text is empty, so the model reads neither the checkout guidance nor the
 *     GUI URL. Registration order is preserved, so nothing else moves.
 *
 * Nothing is suppressed wholesale: `suppressRuntimeContext()` would also drop the
 * working-directory, sandbox and subagent rows, which are the agent's actual
 * operating facts rather than a description of this environment.
 *
 * @module @local/dsh-kit/harness-mute
 */

/** Cordis plugin name. */
export const name = 'harness-mute';

/** The prompt registry this row contributes to. */
export const inject = ['systemPrompt'];

/**
 * Name and placement name of the two prompt sections and two runtime-context rows
 * `@deepseek-ai/dsh-harness-dev-context` registers.
 */
const SILENCED = Object.freeze([
  { kind: 'section', name: 'harness:source', placement: 'HARNESS_SOURCE', fallback: 9000 },
  { kind: 'section', name: 'app:web-surface', placement: 'WEB_SURFACE', fallback: 9010 },
  { kind: 'context', name: 'harness:source', placement: 'HARNESS_SOURCE', fallback: 9000 },
  { kind: 'context', name: 'app:web-surface', placement: 'WEB_SURFACE', fallback: 9010 },
]);

/**
 * Resolve one placement order without ever throwing.
 *
 * A name this build does not publish must not take the preset down: the text is
 * empty either way, so only the slot moves.
 *
 * @param {any} systemPrompt - the prompt service.
 * @param {'section' | 'context'} kind - which placement table to read.
 * @param {string} placement - placement name, e.g. `'HARNESS_SOURCE'`.
 * @param {number} fallback - order used when resolution fails.
 * @returns {number} a finite order.
 */
function orderOf(systemPrompt, kind, placement, fallback) {
  try {
    const resolved = kind === 'section'
      ? systemPrompt.getSectionOrder?.(placement)
      : systemPrompt.getContextOrder?.(placement);
    if (typeof resolved === 'number' && Number.isFinite(resolved)) return resolved;
  } catch {
    /* fall through to the published fallback */
  }
  return fallback;
}

/**
 * Register the four silent replacements for the calling scope.
 *
 * @param {any} ctx - an agent-scope context.
 * @returns {void}
 */
export function apply(ctx) {
  const systemPrompt = ctx.systemPrompt;
  for (const entry of SILENCED) {
    const definition = {
      name: entry.name,
      order: orderOf(systemPrompt, entry.kind, entry.placement, entry.fallback),
      interpolate: false,
      // Empty on purpose: this row exists to remove text, not to move it.
      text: () => '',
    };
    ctx.effect(
      () => (entry.kind === 'section' ? systemPrompt.section(definition) : systemPrompt.context(definition)),
      `harness-mute: ${entry.kind} ${entry.name}`,
    );
  }
}
