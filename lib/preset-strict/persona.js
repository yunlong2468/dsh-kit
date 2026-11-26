/**
 * The strict preset's persona sections, read from an editable store instead of YAML.
 *
 * This replaces the `@deepseek-ai/dsh-persona` row inside the preset. That row registers
 * two prompt sections with the text fixed at load time, so changing the text means editing
 * the YAML and reloading — and a live session keeps the prompt it started with. Here the
 * sections are registered with a **function** for `text`, which the prompt registry calls
 * on every assembly:
 *
 *   dsh-agent-loop `preStep()` → `systemPrompt.assemble()` → `section.text(context)`
 *
 * The agent loop assembles before **every model step**, and notices when the rendering
 * changed: on a DeepSeek route (`systemPromptUpdate: "in-history"`) it appends the new
 * prompt inside the continuing request series, so an edit lands from the session's next
 * step without a restart and without invalidating the cached prefix.
 *
 * Two constraints shaped the implementation:
 *
 *   - **No imports from `@deepseek-ai/*`.** A locally linked package resolves modules from
 *     its own real directory, not from the profile's `node_modules`, so an import here
 *     would need its own junction tree. The section names and order numbers are stable
 *     published constants, so they are carried as literals and verified by test against
 *     the real package.
 *   - **`text` must never throw.** It runs inside assembly; an exception there fails the
 *     model request. Every read is total, with the shipped defaults as the floor.
 *
 * @module @local/dsh-kit/preset-strict/persona
 */

import { DEFAULT_PRESET, readStore } from './store.js';

/** Cordis plugin name. */
export const name = 'preset-persona';

/** The prompt registry this row contributes to. */
export const inject = ['systemPrompt'];

/**
 * Section name for the deployment persona prefix (order 0).
 *
 * Equal to `PERSONA_PREFIX_SECTION` in `@deepseek-ai/dsh-system-prompt`; a test asserts
 * that rather than trusting this comment.
 */
export const PREFIX_SECTION = 'deployment:persona-prefix';

/**
 * Section name for the deployment persona suffix (order 10200, rendered last).
 *
 * Equal to `PERSONA_SUFFIX_SECTION` in `@deepseek-ai/dsh-system-prompt`.
 */
export const SUFFIX_SECTION = 'deployment:persona-suffix';

/**
 * Resolve a section's placement, tolerating a registry that does not expose the name.
 *
 * The order affects where the text lands in the prompt, so a wrong value is visible and
 * bad; but failing to mount would take the whole mode down. A known published number is
 * the safer fallback, reported once.
 *
 * @param {any} systemPrompt - the prompt service.
 * @param {string} orderName - placement name, e.g. `'DEPLOYMENT_PERSONA_PREFIX'`.
 * @param {number} fallback - the published order used when resolution fails.
 * @returns {number} a finite order.
 */
function sectionOrder(systemPrompt, orderName, fallback) {
  try {
    const resolved = systemPrompt.getSectionOrder?.(orderName);
    if (typeof resolved === 'number' && Number.isFinite(resolved)) return resolved;
  } catch {
    /* fall through to the published number */
  }
  console.warn(`[preset-persona] could not resolve section order "${orderName}"; using ${String(fallback)}`);
  return fallback;
}

/**
 * Read one field of the store, never throwing.
 * @param {'prefix' | 'suffix'} field - which text.
 * @returns {string} the current text, or the shipped default.
 */
function fieldOf(field) {
  try {
    return readStore(DEFAULT_PRESET)[field] ?? '';
  } catch {
    // `readStore` is already total; this guards the future.
    return '';
  }
}

/**
 * Register the persona sections for the calling scope.
 *
 * `ctx.effect` disposes both registrations when the scope goes away, which is what keeps a
 * preset unmount from leaving a stale section behind.
 *
 * @param {any} ctx - an agent-scope context.
 */
export function apply(ctx) {
  const systemPrompt = ctx.systemPrompt;

  ctx.effect(
    () =>
      systemPrompt.section({
        name: PREFIX_SECTION,
        order: sectionOrder(systemPrompt, 'DEPLOYMENT_PERSONA_PREFIX', 0),
        // A function, not a string: this is what makes an edit apply without a reload.
        text: () => fieldOf('prefix'),
      }),
    'preset-persona.prefix()',
  );

  ctx.effect(
    () =>
      systemPrompt.section({
        name: SUFFIX_SECTION,
        order: sectionOrder(systemPrompt, 'DEPLOYMENT_PERSONA_SUFFIX', 10200),
        text: () => fieldOf('suffix'),
      }),
    'preset-persona.suffix()',
  );
}
