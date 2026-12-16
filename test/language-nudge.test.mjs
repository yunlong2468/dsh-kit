/**
 * The conditional Chinese-reasoning reminder (`language-nudge`, 1.29.3).
 *
 * 1.29.0 nudged every request with a loud text -> the model narrated the reminder in its
 * reasoning. 1.29.2 went silent -> the test session drifted back to English after step 1.
 * 1.29.3 nudges only while the last reasoning block is English-dominant, with one short
 * line, and goes quiet after two consecutive Chinese blocks.
 *
 * Run: node test/run.mjs
 * @module test/language-nudge.test
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  alreadyReminded,
  apply,
  DEFAULTS,
  guardedPresetOf,
  lastReasoningLanguage,
  MARK,
  NUDGED,
  nextNudgeState,
  normalizeConfig,
  QUIET_AFTER_CHINESE_STREAK,
  reasoningLanguage,
  reminderMessage,
} from '../lib/language-nudge/index.js';

let passed = 0;
const failures = [];
/**
 * Register and run one check.
 * @param {string} name - what it proves.
 * @param {() => void} fn - body.
 */
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`ok   ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`FAIL ${name}: ${error.message}`);
  }
}

/**
 * A context whose sessions map holds `{ sessionId: session }` and whose llm records streams.
 * @param {Record<string, any>} sessions - sessions by id.
 */
function fakeCtx(sessions) {
  const handlers = new Map();
  const streams = [];
  const ctx = {
    get: (service) => (service === 'sessions' ? { get: (id) => sessions[id] } : undefined),
    on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    llm: { stream: (options) => { streams.push(options); return 'streamed'; } },
  };
  return { ctx, handlers, streams };
}

const sessions = {
  strict: { header: { agentPreset: 'strict' } },
  ptc: { header: { agentPreset: 'ptc-unrestricted' } },
  cordis: { header: { agentPreset: 'cordis-unrestricted' } },
  standard: { header: { agentPreset: 'standard' } },
};

/**
 * An outgoing request: system prompt, optional earlier assistant turn with reasoning, user turn.
 * @param {string} sessionId - session key.
 * @param {string | undefined} reasoning - the previous assistant reasoning block, if any.
 * @param {object} [extra] - extra top-level fields.
 */
function request(sessionId, reasoning, extra = {}) {
  const messages = [
    { role: 'system', content: [{ type: 'text', text: 'You are an AI agent.' }] },
  ];
  if (reasoning !== undefined) {
    messages.push({
      role: 'assistant',
      content: [
        { type: 'reasoning', text: reasoning },
        { type: 'text', text: '好的，我来处理。' },
      ],
    });
  }
  messages.push({ role: 'user', content: [{ type: 'text', text: '帮我看一下这段数据' }] });
  return { sessionId, model: 'deepseek-flash', messages, ...extra };
}

const EN = 'Let me check the tools available on this MCP server. I should first list the resources and templates, then call a few read-only tools to see what is there.';
const ZH = '用户想看看这个 MCP 服务器有哪些功能。我先列一下资源和模板，再挑几个只读工具看看返回什么，最后用中文总结。';

test('defaults: three guarded presets and one short, natural reminder line', () => {
  const cfg = normalizeConfig({});
  assert.deepEqual(cfg.presets, ['strict', 'ptc-unrestricted', 'cordis-unrestricted']);
  assert.deepEqual(DEFAULTS.presets, cfg.presets);
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.text, '请用中文思考和回答。');
  assert.ok(cfg.text.includes(MARK));
  assert.equal(/思维链|reasoning|最高优先级|一律|务必|必须|不要/.test(cfg.text), false, 'nothing meta to narrate back');
  assert.equal(normalizeConfig({ enabled: false }).enabled, false);
  assert.equal(normalizeConfig({ text: '   ' }).text, DEFAULTS.text, 'blank text falls back to the default');
  assert.equal(QUIET_AFTER_CHINESE_STREAK, 2);
});

test('reasoningLanguage: Chinese-dominant, English-dominant, and no text', () => {
  assert.equal(reasoningLanguage(ZH), 'zh');
  assert.equal(reasoningLanguage(EN), 'en');
  assert.equal(reasoningLanguage('我先读一下 `dsh-tools` 的 README，然后 run a quick check'), 'zh', 'code and identifiers do not flip a Chinese block');
  assert.equal(reasoningLanguage(''), 'none');
  assert.equal(reasoningLanguage(undefined), 'none');
  assert.equal(reasoningLanguage('12345 ……'), 'none');
});

test('lastReasoningLanguage reads the latest assistant reasoning block only', () => {
  assert.equal(lastReasoningLanguage(request('strict', EN).messages), 'en');
  assert.equal(lastReasoningLanguage(request('strict', ZH).messages), 'zh');
  assert.equal(lastReasoningLanguage(request('strict', undefined).messages), 'none', 'first step: nothing to judge yet');
  const multi = [
    { role: 'assistant', content: [{ type: 'reasoning', text: EN }] },
    { role: 'user', content: [{ type: 'text', text: ZH }] },
    { role: 'assistant', content: [{ type: 'text', text: EN }] },
  ];
  assert.equal(lastReasoningLanguage(multi), 'en', 'looks at reasoning blocks, ignores later plain-text English');
});

test('the state machine: quiet -> nudging on English -> quiet again after two Chinese blocks', () => {
  let s = { nudging: false, zhStreak: 0 };
  assert.deepEqual(nextNudgeState(s, 'zh'), { nudging: false, zhStreak: 0 }, 'Chinese while quiet stays quiet');
  assert.deepEqual(nextNudgeState(s, 'none'), { nudging: false, zhStreak: 0 }, 'no reasoning yet stays quiet');
  s = nextNudgeState(s, 'en');
  assert.deepEqual(s, { nudging: true, zhStreak: 0 }, 'drift to English turns the reminder on');
  s = nextNudgeState(s, 'zh');
  assert.deepEqual(s, { nudging: true, zhStreak: 1 }, 'one Chinese block: keep nudging');
  s = nextNudgeState(s, 'zh');
  assert.deepEqual(s, { nudging: false, zhStreak: 0 }, 'two consecutive Chinese blocks: quiet again');
  s = nextNudgeState(s, 'en');
  s = nextNudgeState(s, 'zh');
  s = nextNudgeState(s, 'en');
  assert.deepEqual(s, { nudging: true, zhStreak: 0 }, 'relapse restarts the streak');
});

test('apply: quiet on the first step (no reasoning yet); nudges once the previous reasoning was English', () => {
  const { ctx, handlers, streams } = fakeCtx(sessions);
  apply(ctx, {});
  const handler = handlers.get('llm/stream');
  assert.equal(typeof handler, 'function');
  let nextCalls = 0;
  const next = () => { nextCalls += 1; return 'passed'; };

  assert.equal(handler(request('strict', undefined), next), 'passed', 'first step: no reminder');
  assert.equal(streams.length, 0);

  assert.equal(handler(request('strict', ZH), next), 'passed', 'previous reasoning was Chinese: no reminder');
  assert.equal(streams.length, 0);

  assert.equal(handler(request('strict', EN), next), 'streamed', 'drift detected: reminder appended');
  assert.equal(nextCalls, 2);
  assert.equal(streams.length, 1);
  const nudged = streams[0];
  assert.equal(nudged.messages.length, 4);
  const last = nudged.messages[nudged.messages.length - 1];
  assert.equal(last.role, 'system');
  assert.deepEqual(last.content, [{ type: 'text', text: cfgText() }]);
  assert.equal(nudged[NUDGED], true, 'marker set for the re-entrant call');
  assert.equal(nudged.model, 'deepseek-flash', 'other request fields carried over');
});

test('the re-entrant call passes through; the reminder repeats while drifting, then stops', () => {
  const { ctx, handlers, streams } = fakeCtx(sessions);
  apply(ctx, {});
  const handler = handlers.get('llm/stream');
  const next = () => 'passed';
  handler(request('strict', EN), next);
  const nudged = streams[streams.length - 1];
  assert.equal(handler(nudged, next), 'passed', 'marked call is not nudged again');
  assert.equal(streams.length, 1);

  assert.equal(handler(request('strict', EN), next), 'streamed', 'still English: nudge again');
  assert.equal(streams.length, 2, 'one short line while drifting');
  assert.equal(handler(request('strict', ZH), next), 'streamed', 'first Chinese block: still on');
  assert.equal(handler(request('strict', ZH), next), 'passed', 'second Chinese block: quiet');
  assert.equal(handler(request('strict', ZH), next), 'passed', 'stays quiet while Chinese');
  assert.equal(streams.length, 3);
});

test('only the three guarded presets are touched; one-shot calls are never nudged', () => {
  const { ctx, handlers, streams } = fakeCtx(sessions);
  apply(ctx, {});
  const handler = handlers.get('llm/stream');
  const next = () => 'passed';
  assert.equal(handler(request('standard', EN), next), 'passed', 'other presets untouched');
  assert.equal(handler(request('missing', EN), next), 'passed', 'unknown session untouched');
  assert.equal(handler(request('strict', EN, { purpose: 'session-title' }), next), 'passed', 'title call untouched');
  assert.equal(handler(request('strict', EN, { purpose: 'compaction' }), next), 'passed', 'compaction untouched');
  assert.equal(streams.length, 0);
  assert.equal(guardedPresetOf(ctx, request('ptc', EN), ['strict']), undefined);
  assert.equal(guardedPresetOf(ctx, request('ptc', EN), ['ptc-unrestricted']), 'ptc-unrestricted');
});

test('an already-reminded request passes through; disabled plugin registers nothing; failures never block', () => {
  const { ctx, handlers, streams } = fakeCtx(sessions);
  apply(ctx, {});
  const handler = handlers.get('llm/stream');
  handler(request('strict', EN), () => 'passed');
  const nudged = streams[streams.length - 1];
  // Same request again without the marker: the trailing reminder is already there.
  const plain = { ...nudged };
  delete plain[NUDGED];
  assert.equal(alreadyReminded(nudged.messages), true);
  assert.equal(handler(plain, () => 'passed'), 'passed');

  const second = fakeCtx(sessions);
  apply(second.ctx, { enabled: false });
  assert.equal(second.handlers.size, 0, 'disabled: no listener');
  assert.equal(typeof reminderMessage('x').content[0].text, 'string');

  const broken = { get: () => { throw new Error('service unavailable'); }, on: () => {}, llm: {} };
  let nextCalls = 0;
  const c2 = { ctx: broken, handlers: new Map(), streams: [] };
  apply(c2.ctx, {});
  // apply registered on a no-op on(); just make sure the pure guard is defensive
  assert.equal(guardedPresetOf(c2.ctx, request('strict', EN), ['strict']), undefined);
});

test('the kit patch re-enables the row for the three presets and ships locale + icon', () => {
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  const at = patch.indexOf('- id: language-nudge');
  assert.ok(at > 0, 'row present');
  const block = patch.slice(at, at + 420);
  assert.match(block, /@local\/dsh-kit\/language-nudge/);
  assert.match(block, /enabled: true/, 'conditional reminder is on since 1.29.3');
  for (const preset of ['strict', 'ptc-unrestricted', 'cordis-unrestricted']) assert.ok(block.includes(`- ${preset}`), preset);

  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.exports['./language-nudge'], './lib/language-nudge/index.js');
  assert.equal(pkg.exports['./language-nudge/locale/*.json'], './language-nudge/locale/*.json');
  assert.equal(pkg.exports['./language-nudge/icon'], './language-nudge/icon.svg');
  const zh = JSON.parse(readFileSync(new URL('../language-nudge/locale/zh.json', import.meta.url), 'utf8'));
  assert.match(zh.meta.title, /[\u4e00-\u9fa5]/);
  assert.match(zh.meta.description, /[\u4e00-\u9fa5]/);
  const svg = readFileSync(new URL('../language-nudge/icon.svg', import.meta.url), 'utf8');
  assert.match(svg, /^<svg[\s\S]*viewBox="0 0 64 64"/);
});

/** The default reminder text, read through the normalizer. */
function cfgText() {
  return normalizeConfig({}).text;
}

console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
