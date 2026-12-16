/**
 * A just-in-time reminder that brings the reasoning back to Chinese — and then gets out of
 * the way.
 *
 * History: 1.29.0 put a loud reminder at the end of every request. It worked, but the
 * model answered the reminder inside its own reasoning ("继续使用中文推理" …) — visible
 * noise in the work steps. 1.29.2 removed the reminder and kept only a quiet prompt-level
 * preference; a test session then drifted back to English after the first step (1 of 4
 * reasoning blocks stayed Chinese-dominant).
 *
 * Since 1.29.3 the reminder is conditional and short:
 *
 *   - read the most recent assistant reasoning block in the outgoing history;
 *   - the session is "quiet" until that reasoning is English-dominant;
 *   - while drifting, append one short system line at the end of the request
 *     ("请用中文思考和回答。") — no mention of reasoning/思维链/不要, nothing to narrate;
 *   - once two consecutive reasoning blocks are Chinese-dominant, go quiet again.
 *
 * The state machine is per session and lives in memory; nothing is written to the session
 * log or the profile. Requests that are already quiet are passed through untouched.
 *
 * @module @local/dsh-kit/language-nudge
 */

import { presetOf } from '../refusal-reverse/index.js';

/** Cordis plugin name. */
export const name = 'language-nudge';

/** Name shown in the plugin list before its locale dictionary is read. */
export const displayName = '中文思考提醒';

/** The language model service this plugin wraps. */
export const inject = ['llm'];

/** Marks a request this plugin already handled (object-spread keeps symbols). */
export const NUDGED = Symbol.for('dsh-kit.language-nudge.applied');

/** Phrase inside the reminder text, used to detect an already-present reminder. */
export const MARK = '请用中文思考和回答';

/** Defaults. The three guarded presets; the text is appended verbatim. */
export const DEFAULTS = Object.freeze({
  enabled: true,
  presets: ['strict', 'ptc-unrestricted', 'cordis-unrestricted'],
  text: `${MARK}。`,
});

/** How many consecutive Chinese-dominant reasoning blocks turn the reminder off again. */
export const QUIET_AFTER_CHINESE_STREAK = 2;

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
  const last = Array.isArray(messages) ? messages[messages.length - 1] : undefined;
  if (last === undefined || last === null) return false;
  const content = last.content;
  if (typeof content === 'string') return content.includes(MARK);
  if (!Array.isArray(content)) return false;
  return content.some((block) => typeof block?.text === 'string' && block.text.includes(MARK));
}

/**
 * Classify one piece of reasoning text.
 *
 * Chinese characters are counted individually and English as words; a block counts as
 * Chinese-dominant when it has more Chinese characters than half as many English words
 * (mixed text with lots of code/identifiers still reads as Chinese).
 *
 * @param {unknown} text - reasoning text.
 * @returns {'zh' | 'en' | 'none'} the language class.
 */
export function reasoningLanguage(text) {
  if (typeof text !== 'string' || text.trim() === '') return 'none';
  const zh = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const en = (text.match(/[A-Za-z]+/g) || []).length;
  if (zh === 0 && en === 0) return 'none';
  return zh > en * 0.5 ? 'zh' : 'en';
}

/**
 * Language of the most recent assistant reasoning block in the outgoing history.
 *
 * The host sends previous assistant messages (including their `reasoning` blocks) back on
 * every step, so this is exactly what the model thought last time.
 *
 * @param {readonly any[]} messages - outgoing request messages.
 * @returns {'zh' | 'en' | 'none'} the language class, 'none' when no reasoning is present.
 */
export function lastReasoningLanguage(messages) {
  if (!Array.isArray(messages)) return 'none';
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue;
    const texts = message.content
      .filter((block) => block?.type === 'reasoning' && typeof block.text === 'string' && block.text.trim() !== '')
      .map((block) => block.text);
    if (texts.length === 0) continue;
    return reasoningLanguage(texts.join('\n'));
  }
  return 'none';
}

/**
 * Drift state machine.
 *
 * quiet --(english reasoning seen)--> nudging
 * nudging --(one Chinese block)--> nudging (streak 1)
 * nudging --(second consecutive Chinese block)--> quiet
 * nudging --(English again)--> nudging (streak 0)
 *
 * @param {{ nudging: boolean, zhStreak: number }} prev - previous state.
 * @param {'zh' | 'en' | 'none'} lang - language of the latest reasoning block.
 * @returns {{ nudging: boolean, zhStreak: number }} the next state.
 */
export function nextNudgeState(prev, lang) {
  const current = prev !== null && typeof prev === 'object' ? prev : { nudging: false, zhStreak: 0 };
  if (lang === 'en') return { nudging: true, zhStreak: 0 };
  if (lang === 'zh' && current.nudging === true) {
    const zhStreak = (Number(current.zhStreak) || 0) + 1;
    return zhStreak >= QUIET_AFTER_CHINESE_STREAK ? { nudging: false, zhStreak: 0 } : { nudging: true, zhStreak };
  }
  return { nudging: current.nudging === true, zhStreak: Number(current.zhStreak) || 0 };
}

/**
 * Resolve the session's preset and check it against the allow-list.
 *
 * @param {any} ctx - plugin context.
 * @param {any} options - outgoing request options.
 * @param {string[]} presets - allowed presets.
 * @returns {string | undefined} the preset when the session is guarded.
 */
export function guardedPresetOf(ctx, options, presets) {
  let session;
  try {
    session = ctx.get?.('sessions')?.get?.(options?.sessionId);
  } catch {
    session = undefined;
  }
  const preset = presetOf(ctx, session);
  return preset !== undefined && presets.includes(preset) ? preset : undefined;
}

/**
 * Mount the conditional reminder on the model stream.
 *
 * @param {any} ctx - host plugin context.
 * @param {unknown} [rawConfig] - row config.
 * @returns {void}
 */
export function apply(ctx, rawConfig) {
  const cfg = normalizeConfig(rawConfig);
  if (cfg.enabled !== true) return;
  /** @type {Map<string, { nudging: boolean, zhStreak: number }>} */
  const states = new Map();
  ctx.on('llm/stream', (options, next) => {
    try {
      if (options?.[NUDGED] === true) return next();
      if (options?.purpose !== undefined) return next();
      const messages = options?.messages;
      if (!Array.isArray(messages) || messages.length === 0) return next();
      const preset = guardedPresetOf(ctx, options, cfg.presets);
      if (preset === undefined) return next();
      const sessionId = String(options?.sessionId ?? '');
      const previous = states.get(sessionId) ?? { nudging: false, zhStreak: 0 };
      const state = nextNudgeState(previous, lastReasoningLanguage(messages));
      states.set(sessionId, state);
      if (state.nudging !== true) return next();
      if (alreadyReminded(messages)) return next();
      return ctx.llm.stream({ ...options, messages: [...messages, reminderMessage(cfg.text)], [NUDGED]: true });
    } catch {
      /* the reminder must never block a model call */
      return next();
    }
  }, { global: true });
}
