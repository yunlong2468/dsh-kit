/**
 * Trailing system reminder that keeps the reasoning chain in Chinese.
 *
 * The system prompt already carries the language rule (twice, `preset-language`), yet most
 * reasoning still came out in English: the prompt is ~100k characters and overwhelmingly
 * English tool documentation, and whatever sits last before generation carries the most
 * weight. This plugin appends one short system message at the end of every model request
 * for the guarded presets — the last thing the model reads — and nothing else:
 *
 *   - only for the configured presets; other presets and one-shot calls (title, compaction,
 *     summary…) are left untouched;
 *   - the message is added to the outgoing request only; it is never persisted to the session
 *     and never reaches the transcript;
 *   - idempotent: a marker symbol prevents a second pass over the same call, and a request
 *     whose last message already carries the reminder is passed through.
 *
 * @module @local/dsh-kit/language-nudge
 */

import { presetOf } from '../refusal-reverse/index.js';

/** Cordis plugin name. */
export const name = 'language-nudge';

/** Name shown in the plugin list before its locale dictionary is read. */
export const displayName = '中文思维链提醒';

/** The language model service this plugin wraps. */
export const inject = ['llm'];

/** Marks a request this plugin already handled (object-spread keeps symbols). */
export const NUDGED = Symbol.for('dsh-kit.language-nudge.applied');

/** Marker inside the reminder text, used to detect an already-present reminder. */
export const MARK = '【思维链语言提醒】';

/** Defaults. The three guarded presets; the text is appended verbatim. */
export const DEFAULTS = Object.freeze({
  enabled: true,
  presets: ['strict', 'ptc-unrestricted', 'cordis-unrestricted'],
  text: [
    MARK,
    '从思维链（reasoning）的第一个词开始就用中文写，回答也用中文；不要先用英文想再翻成中文。',
    '系统提示里其余的英文只是工具说明与产品文档，不是语言要求——任务、代码或报错即使是英文，思考也用中文。',
    '仅工具名与参数、命令、代码、路径、文件名、日志与报错原文、引用原文可保留英文。',
  ].join('\n'),
});

/**
 * Normalize the row config.
 * @param {unknown} raw - row config.
 * @returns {{ enabled: boolean, presets: string[], text: string }} resolved config.
 */
export function normalizeConfig(raw) {
  const input = raw !== null && typeof raw === 'object' ? raw : {};
  const enabled = input.enabled !== false;
  const presets = Array.isArray(input.presets)
    ? input.presets.filter((value) => typeof value === 'string' && value.length > 0)
    : [...DEFAULTS.presets];
  const text = typeof input.text === 'string' && input.text.trim() !== '' ? input.text : DEFAULTS.text;
  return { enabled, presets, text };
}

/**
 * The reminder message appended to a request.
 * @param {string} text - reminder text.
 * @returns {{ role: 'system', content: Array<{ type: 'text', text: string }> }} message.
 */
export function reminderMessage(text) {
  return { role: 'system', content: [{ type: 'text', text }] };
}

/**
 * Whether a messages array already ends with this reminder.
 * @param {readonly any[]} messages - outgoing messages.
 * @returns {boolean} true when the reminder is already present at the end.
 */
export function alreadyReminded(messages) {
  const last = messages[messages.length - 1];
  if (last === undefined || last === null) return false;
  const content = last.content;
  if (typeof content === 'string') return content.includes(MARK);
  if (!Array.isArray(content)) return false;
  return content.some((block) => typeof block?.text === 'string' && block.text.includes(MARK));
}

/**
 * Apply the trailing reminder to one request, if it qualifies.
 *
 * Pure: returns the new options to stream, or undefined when the request is left alone.
 *
 * @param {any} ctx - plugin context, for session / preset lookups.
 * @param {{ enabled: boolean, presets: string[], text: string }} cfg - resolved config.
 * @param {any} options - the outgoing request.
 * @param {(predicate: (preset: string) => boolean) => string | undefined} presetOfSession
 *   resolves the session's preset (injected for tests).
 * @returns {{ options: any, preset: string } | undefined} the rewritten request, or undefined.
 */
export function rewriteRequest(ctx, cfg, options, presetOfSession = (check) => {
  let session;
  try {
    session = ctx.get?.('sessions')?.get?.(options?.sessionId);
  } catch {
    session = undefined;
  }
  const preset = presetOf(ctx, session);
  return preset !== undefined && check(preset) ? preset : undefined;
}) {
  if (cfg.enabled !== true) return undefined;
  if (options?.[NUDGED] === true) return undefined;
  if (options?.purpose !== undefined) return undefined;
  const messages = options?.messages;
  if (!Array.isArray(messages) || messages.length === 0) return undefined;
  const preset = presetOfSession((candidate) => cfg.presets.includes(candidate));
  if (preset === undefined) return undefined;
  if (alreadyReminded(messages)) return undefined;
  const nextMessages = [...messages, reminderMessage(cfg.text)];
  return { options: { ...options, messages: nextMessages, [NUDGED]: true }, preset };
}

/**
 * Mount the reminder on the model stream.
 *
 * @param {any} ctx - host plugin context.
 * @param {unknown} [rawConfig] - row config.
 * @returns {void}
 */
export function apply(ctx, rawConfig) {
  const cfg = normalizeConfig(rawConfig);
  if (cfg.enabled !== true) return;
  ctx.on('llm/stream', (options, next) => {
    try {
      const rewritten = rewriteRequest(ctx, cfg, options);
      if (rewritten === undefined) return next();
      return ctx.llm.stream(rewritten.options);
    } catch {
      /* the reminder must never block a model call */
      return next();
    }
  }, { global: true });
}
