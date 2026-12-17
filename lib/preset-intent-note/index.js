/**
 * How to read the intent-detection diagnostic, for the 无限制创造模式 preset only.
 *
 * That preset is the one where the agent is expected to build and inspect its own tooling.
 * When a person asks why a turn was judged a refusal, it needs the numbers, not a story:
 * the panel exports a JSON object, and a CLI prints the same one. Telling the agent the
 * command — and that it may not invent values — is what makes "读一下意图识别诊断" work.
 *
 * The section is mounted only inside that preset (see `cordis.patch.yml`), so the other two
 * presets keep their prompt unchanged.
 *
 * @module @local/dsh-kit/preset-intent-note
 */

/** Cordis plugin name. */
export const name = 'preset-intent-note';

/** The prompt registry this row contributes to. */
export const inject = ['systemPrompt'];

/** Stable section name; unique so nothing is replaced by accident. */
export const SECTION = 'kit:intent-diagnostic';

/** Placement: just before the persona suffix (the language-rule block was removed in 1.30.0). */
const FALLBACK_ORDER = 10180;

/** The instruction itself. */
export const TEXT = [
  '## 读取意图识别诊断',
  '需要解释某次判定、或核对参数是否生效时，先读真实数据，不要凭印象描述：',
  '- 命令行：`node <dsh-kit 目录>/tools/intent-report.mjs --json`；应用在运行时加 `--url http://127.0.0.1:<端口>/refusal-reverse/report`，或直接读面板「导出诊断 JSON」得到的文件。',
  '- 返回字段：`effective`（当前生效参数）、`runtime`（本轮工具调用/结果/失败/步骤/当前加分）、`runtime.recent`（最近判定：有效分、原始分、抵扣、命中族）。',
  '- 界面内的同一份数据在同名页签「意图识别配置」：参数可改、证据只读。',
  '报告里没有的数字不要编；缺字段就说缺字段。',
].join('\n');

/**
 * Resolve the placement: before the persona suffix when the registry can say where it is.
 *
 * @param {any} systemPrompt - the prompt service.
 * @returns {number} a finite order.
 */
function placementOf(systemPrompt) {
  try {
    const suffix = systemPrompt.getSectionOrder?.('PERSONA_SUFFIX');
    if (typeof suffix === 'number' && Number.isFinite(suffix)) return suffix - 30;
  } catch {
    /* fall through */
  }
  return FALLBACK_ORDER;
}

/**
 * Register the diagnostic instruction for the calling scope.
 *
 * @param {any} ctx - an agent-scope context.
 * @returns {void}
 */
export function apply(ctx) {
  const systemPrompt = ctx.systemPrompt;
  if (systemPrompt === undefined) return;
  const order = placementOf(systemPrompt);
  ctx.effect(
    () => systemPrompt.section({
      name: SECTION,
      order,
      interpolate: false,
      text: () => TEXT,
    }),
    'preset-intent-note: diagnostic reading',
  );
}
