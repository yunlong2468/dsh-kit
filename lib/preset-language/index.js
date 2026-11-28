/**
 * The three presets' output language: Chinese, for the answer and for the thinking.
 *
 * The prompts these presets carry are Chinese, the user writes Chinese, and the work
 * products are Chinese — but the model's reasoning drifts into English on its own,
 * because most of the surrounding material (tool schemas, file contents, the harness
 * itself) is English. The drift is not cosmetic: a plan thought through in English
 * then restated in Chinese loses detail twice, and the user cannot audit a reasoning
 * trail they cannot read.
 *
 * So this row states the rule once, in one section, for every preset that mounts it:
 * think in Chinese, answer in Chinese, and keep English only where it is the artifact
 * itself — tool names and arguments, commands, code, paths, log lines, and identifiers
 * the user asked to preserve.
 *
 * It registers its own section name, so it neither replaces nor reorders the persona
 * the strict preset reads from its editable store: the rule sits immediately before
 * the persona suffix, which stays last.
 *
 * @module @local/dsh-kit/preset-language
 */

/** Cordis plugin name. */
export const name = 'preset-language';

/** The prompt registry this row contributes to. */
export const inject = ['systemPrompt'];

/** Stable section name; unique so nothing is replaced by accident. */
export const SECTION = 'kit:reasoning-language';

/** Placement used when the registry does not publish a persona-suffix order. */
const FALLBACK_ORDER = 10190;

/** The rule itself. */
export const TEXT = [
  '## 语言',
  '回答与思维链一律用中文，包括中间的推理、计划、步骤说明和自查。',
  '英文只出现在它本身就是产物或原文的地方：工具名与工具参数、命令、代码、路径与文件名、日志与报错原文、以及用户要求保留的英文标识。',
  '不要先用英文想一遍再翻成中文；从第一个字开始就用中文推理。',
].join('\n');

/**
 * Resolve the placement: just before the persona suffix, so the suffix stays last.
 *
 * @param {any} systemPrompt - the prompt service.
 * @returns {number} a finite order.
 */
function placementOf(systemPrompt) {
  try {
    const suffix = systemPrompt.getSectionOrder?.('PERSONA_SUFFIX');
    if (typeof suffix === 'number' && Number.isFinite(suffix)) return suffix - 10;
  } catch {
    /* fall through */
  }
  return FALLBACK_ORDER;
}

/**
 * Register the language section for the calling scope.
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
}
