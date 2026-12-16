/**
 * The guarded presets' language preference: answer and think in Chinese.
 *
 * Kept deliberately light. The earlier version (1.29.0) shouted the rule twice and a
 * separate plugin repeated it as a trailing system message on every request; the model
 * complied by narrating the reminder inside its own reasoning ("继续使用中文推理" and
 * similar padding), which is the interference this file now avoids.
 *
 * One quiet sentence at the top and the same sentence near the end; no "highest priority",
 * no examples, no "don't think in English first".
 *
 * @module @local/dsh-kit/preset-language
 */

/** Cordis plugin name. */
export const name = 'preset-language';

/** The prompt registry this row contributes to. */
export const inject = ['systemPrompt'];

/** Stable section name for the rule placed near the end; unique so nothing is replaced. */
export const SECTION = 'kit:reasoning-language';

/** Short repeat placed right after the persona prefix (top of the prompt). */
export const TOP_SECTION = 'kit:reasoning-language-top';

/** Placement used when the registry does not publish a persona-suffix order. */
const FALLBACK_ORDER = 10190;

/** Placement used when the registry does not publish a persona-prefix order. */
const FALLBACK_TOP_ORDER = 2;

/** The quiet preference placed near the end of the prompt. */
export const TEXT = [
  '## 语言',
  '用中文回答；思考时也用中文。',
  '工具名与参数、命令、代码、路径、文件名、日志与报错原文、引用原文保持原样即可。',
].join('\n');

/** Short repeat at the top of the prompt. */
export const TOP_TEXT = '用中文回答，思考也用中文；工具名、命令、代码、路径、报错原文保持原样。';

/**
 * Resolve the placement before the persona suffix, so the suffix stays last.
 *
 * @param {any} systemPrompt - the prompt service.
 * @returns {number} a finite order.
 */
function placementOf(systemPrompt) {
  try {
    const suffix = systemPrompt.getSectionOrder?.('DEPLOYMENT_PERSONA_SUFFIX');
    if (typeof suffix === 'number' && Number.isFinite(suffix)) return suffix - 10;
  } catch {
    /* fall through */
  }
  return FALLBACK_ORDER;
}

/**
 * Resolve the placement just after the persona prefix (start of the prompt).
 *
 * @param {any} systemPrompt - the prompt service.
 * @returns {number} a finite order.
 */
function topPlacementOf(systemPrompt) {
  try {
    const prefix = systemPrompt.getSectionOrder?.('DEPLOYMENT_PERSONA_PREFIX');
    if (typeof prefix === 'number' && Number.isFinite(prefix)) return prefix + 2;
  } catch {
    /* fall through */
  }
  return FALLBACK_TOP_ORDER;
}

/**
 * Register both language sections for the calling scope.
 *
 * @param {any} ctx - an agent-scope context.
 * @returns {void}
 */
export function apply(ctx) {
  const systemPrompt = ctx.systemPrompt;
  const order = placementOf(systemPrompt);
  ctx.effect(
    () => systemPrompt.section({
      name: SECTION,
      order,
      interpolate: false,
      text: () => TEXT,
    }),
    'preset-language: reasoning language',
  );
  const topOrder = topPlacementOf(systemPrompt);
  ctx.effect(
    () => systemPrompt.section({
      name: TOP_SECTION,
      order: topOrder,
      interpolate: false,
      text: () => TOP_TEXT,
    }),
    'preset-language: reasoning language (top anchor)',
  );
}
