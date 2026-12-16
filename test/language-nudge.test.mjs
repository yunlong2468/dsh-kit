/**
 * The trailing Chinese-reasoning reminder (`language-nudge`).
 *
 * The prompt-level language rule alone did not move the reasoning language: sampled session
 * logs showed 943 of 995 reasoning blocks were English-dominant. The reminder is appended as
 * the LAST message of each outgoing request for the three guarded presets, because what is
 * read last weighs most. These checks pin the allow-list, the skip rules, purity (the
 * caller's messages are never mutated) and the wiring in the kit patch.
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
  MARK,
  NUDGED,
  normalizeConfig,
  reminderMessage,
  rewriteRequest,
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

/** A minimal outgoing request ending with the user's message. */
function request(sessionId, extra = {}) {
  return {
    sessionId,
    model: 'deepseek-flash',
    messages: [
      { role: 'system', content: [{ type: 'text', text: 'You are an AI agent.' }] },
      { role: 'user', content: [{ type: 'text', text: '帮我看一下代码' }] },
    ],
    ...extra,
  };
}

const allowed = { strict: { header: { agentPreset: 'strict' } }, ptc: { header: { agentPreset: 'ptc-unrestricted' } }, cordis: { header: { agentPreset: 'cordis-unrestricted' } }, standard: { header: { agentPreset: 'standard' } } };

test('defaults: three guarded presets and a reminder that says what English is', () => {
  const cfg = normalizeConfig({});
  assert.deepEqual(cfg.presets, ['strict', 'ptc-unrestricted', 'cordis-unrestricted']);
  assert.deepEqual(DEFAULTS.presets, cfg.presets);
  assert.equal(cfg.enabled, true);
  for (const needle of [MARK, '思维链', '中文', '工具', '英文']) assert.ok(cfg.text.includes(needle), needle);
  assert.equal(normalizeConfig({ enabled: false }).enabled, false);
  assert.equal(normalizeConfig({ text: '   ' }).text, DEFAULTS.text, 'blank text falls back to the default');
});

test('the reminder is appended as the LAST message, for the three presets only', () => {
  const { ctx } = fakeCtx(allowed);
  const cfg = normalizeConfig({});
  for (const id of ['strict', 'ptc', 'cordis']) {
    const original = request(id);
    const out = rewriteRequest(ctx, cfg, original);
    assert.ok(out, `${id} is nudged`);
    assert.equal(out.preset, allowed[id].header.agentPreset);
    assert.equal(out.options.messages.length, original.messages.length + 1);
    const last = out.options.messages[out.options.messages.length - 1];
    assert.equal(last.role, 'system');
    assert.deepEqual(last.content, [{ type: 'text', text: cfg.text }]);
    assert.equal(original.messages.length, 2, 'caller array untouched');
    assert.equal(out.options[NUDGED], true, 'marker set for the re-entrant call');
    assert.equal(out.options.model, 'deepseek-flash', 'other request fields carried over');
  }
  assert.equal(rewriteRequest(ctx, cfg, request('standard')), undefined, 'other presets untouched');
  assert.equal(rewriteRequest(ctx, cfg, request('missing')), undefined, 'unknown session untouched');
});

test('one-shot calls (title, compaction, summary) are never nudged', () => {
  const { ctx } = fakeCtx(allowed);
  const cfg = normalizeConfig({});
  for (const purpose of ['session-title', 'compaction', 'summary']) {
    assert.equal(rewriteRequest(ctx, cfg, request('strict', { purpose })), undefined, purpose);
  }
});

test('the re-entrant call and an already-reminded request pass through', () => {
  const { ctx } = fakeCtx(allowed);
  const cfg = normalizeConfig({});
  const first = rewriteRequest(ctx, cfg, request('strict'));
  assert.equal(rewriteRequest(ctx, cfg, first.options), undefined, 'marker stops the second pass');
  const withReminder = { sessionId: 'strict', messages: [...request('strict').messages, reminderMessage(cfg.text)] };
  assert.equal(alreadyReminded(withReminder.messages), true);
  assert.equal(rewriteRequest(ctx, cfg, withReminder), undefined);
  assert.equal(alreadyReminded([{ role: 'user', content: '普通消息，不含标记' }]), false);
  assert.equal(alreadyReminded([]), false);
});

test('disabled plugin and empty message lists do nothing', () => {
  const { ctx } = fakeCtx(allowed);
  assert.equal(rewriteRequest(ctx, normalizeConfig({ enabled: false }), request('strict')), undefined);
  assert.equal(rewriteRequest(ctx, normalizeConfig({}), request('strict', { messages: [] })), undefined);
});

test('apply: an allowed request is re-streamed once with the reminder; others go to next()', () => {
  const { ctx, handlers, streams } = fakeCtx(allowed);
  apply(ctx, {});
  const handler = handlers.get('llm/stream');
  assert.equal(typeof handler, 'function');
  assert.deepEqual([...handlers.keys()], ['llm/stream']);

  let nextCalls = 0;
  const result = handler(request('strict'), () => { nextCalls += 1; return 'passed'; });
  assert.equal(result, 'streamed');
  assert.equal(nextCalls, 0, 'the stream went through ctx.llm.stream, not next');
  assert.equal(streams.length, 1);
  assert.equal(streams[0].messages.length, 3);
  assert.equal(streams[0].messages[2].content[0].text.includes(MARK), true);

  // The re-entrant call carries the marker and must fall through to next().
  assert.equal(handler(streams[0], () => { nextCalls += 1; return 'passed'; }), 'passed');
  assert.equal(nextCalls, 1);

  // A non-guarded preset passes straight through.
  assert.equal(handler(request('standard'), () => { nextCalls += 1; return 'passed'; }), 'passed');
  assert.equal(nextCalls, 2);
  assert.equal(streams.length, 1, 'no extra streams for skipped requests');
});

test('a failing lookup never blocks the model call', () => {
  const handlers = new Map();
  const ctx = {
    get: () => { throw new Error('service unavailable'); },
    on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    llm: { stream: () => 'unexpected' },
  };
  apply(ctx, {});
  let nextCalls = 0;
  const out = handlers.get('llm/stream')(request('strict'), () => { nextCalls += 1; return 'passed'; });
  assert.equal(out, 'passed');
  assert.equal(nextCalls, 1);
});

test('enabled:false does not register the listener at all', () => {
  const { ctx, handlers } = fakeCtx(allowed);
  apply(ctx, { enabled: false });
  assert.equal(handlers.size, 0);
});

test('the kit patch mounts the row for the three presets and ships locale + icon', () => {
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  const at = patch.indexOf('- id: language-nudge');
  assert.ok(at > 0, 'row present');
  const block = patch.slice(at, at + 420);
  assert.match(block, /@local\/dsh-kit\/language-nudge/);
  for (const preset of ['strict', 'ptc-unrestricted', 'cordis-unrestricted']) assert.ok(block.includes(`- ${preset}`), preset);
  assert.match(block, /enabled: false/, 'the per-request reminder is off by default since 1.29.2');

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

console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
