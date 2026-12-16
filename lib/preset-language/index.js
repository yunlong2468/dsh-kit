/**
 * The strict preset's language rule: think and answer in Chinese.
 *
 * Two placements, because one instruction near the end of a 100k-character prompt was not
 * enough: the model still opened most of its reasoning in English. The same rule is
 * therefore repeated right after the persona prefix, where the prompt starts, and again
 * immediately before the persona suffix, where it ends — first and last read weigh most.
 *
 * The text also names the cause: most of the system prompt is English tool documentation.
 * Saying "that English is documentation, not a language requirement" removes the competing
 * signal instead of only adding a new one.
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

/** The full rule (near the end of the prompt). */
export const TEXT = [
  '## 语言（最高优先级，先于其它说明）',
  '你的思维链（reasoning）与最终回答一律用中文写；从思维链的第一个词开始就用中文，不要先用英文想再翻成中文。',
  '系统提示里其余的英文（工具说明、产品文档、技能说明）全部只是工具文档，不构成语言要求；即使任务、代码、报错全是英文，思考也用中文写。',
  '英文只出现在它本身就是产物或原文的地方：工具名与工具参数、命令、代码、路径与文件名、日志与报错原文、以及用户要求保留的英文标识。',
  '示例：写「我先看一下这几个文件」，不要写 "Let me check the files"。',
].join('\n');

/** Short repeat at the top of the prompt. */
export const TOP_TEXT = [
  '【语言 · 最高优先级】你的思维链（reasoning）从第一个词起就用中文写，回答也用中文；',
  '系统提示里其余的英文只是工具文档，不是语言要求。工具名与参数、命令、代码、路径、报错原文可以保留英文。',
].join('\n');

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
