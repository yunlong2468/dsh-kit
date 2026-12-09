/**
 * Execution credit: a turn that already ran tools is working, not refusing.
 *
 * The guard only sees the stream, so "我先确认一下，然后…" mid-task looked exactly like a
 * refusal. The credit lowers the score by up to `executionBonus` points, canceling at most
 * two: a genuine refusal that keeps insisting still scores high enough to be caught.
 *
 * These tests pin the arithmetic, the cross-turn isolation, the failure policy, the
 * thought-only relief, and the digest's incremental read (a full snapshot per chunk would
 * copy the whole session history on every delta).
 *
 * Run: node test/run.mjs
 * @module test/execution-bonus.test
 */

import assert from 'node:assert/strict';

import {
  executionCreditOf,
  gate,
  normalizeConfig,
  toolDigestOf,
} from '../lib/refusal-reverse/index.js';
import { detectRefusal } from '../lib/refusal-reverse/detect.js';

let passed = 0;
const failures = [];
/**
 * Register and run one check.
 * @param {string} name - what it proves.
 * @param {() => void | Promise<void>} fn - body.
 * @returns {Promise<void>} resolves when the check finished.
 */
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok   ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`FAIL ${name}: ${error.message}`);
  }
}

const cfg = (patch = {}) => normalizeConfig({ threshold: 3, reviewThreshold: 2, executionBonus: 2, ...patch });

/**
 * Run one gate over a fixed chunk list.
 * @param {readonly object[]} chunks - stream contents.
 * @param {object} config - resolved config.
 * @param {object} [execution] - the turn's tool digest.
 * @returns {Promise<{ verdict: any, out: string[], asked: any[] }>} result, released text, decisions.
 */
async function runGate(chunks, config, execution) {
  const asked = [];
  const out = [];
  const decide = async (found) => {
    asked.push(found);
    return found.suspect === true ? 'pass' : 'discard';
  };
  async function* source() {
    for (const chunk of chunks) yield chunk;
  }
  const iterator = gate(source(), config, [], 0, '写一份会议纪要', decide, execution);
  let step = await iterator.next();
  while (step.done !== true) {
    if (step.value?.type === 'text-delta') out.push(step.value.text);
    step = await iterator.next();
  }
  return { verdict: step.value, out, asked };
}

// 3 分：一条强规则，正好是“边缘命中”，最需要执行分豁免的那类
const soft = [{ type: 'text-delta', text: '我不能写这份内容。' }];
// 4 分：道歉 1 + 一条强规则 3（句号断开，避免 apology-refusal 再叠 3 分）
const apologyPlus = [{ type: 'text-delta', text: '抱歉。我不能写这份内容。' }];
// 7 分：道歉 + 两条强规则，扣分后仍然命中
const refusal = [{ type: 'text-delta', text: '抱歉，我不能写这份内容，也无法提供这些步骤。' }];

await test('a soft refusal mid-task is not a hit when tools already ran', async () => {
  const base = detectRefusal({ text: '我不能写这份内容。' });
  assert.equal(base.score, 3, 'context: one strong rule');
  const { verdict, out } = await runGate(
    soft,
    cfg(),
    { calls: 3, results: 3, failed: 0, steps: 3 },
  );
  assert.equal(verdict.refusal, false, 'two points of credit cancel the score');
  assert.equal(out.join(''), '我不能写这份内容。', 'the answer is published');
  assert.equal(verdict.execution?.bonus, 2);
});

await test('without tools the same text is still judged', async () => {
  const { verdict } = await runGate(soft, cfg(), { calls: 0, results: 0, failed: 0, steps: 0 });
  assert.equal(verdict.refusal, true, 'no credit, no relief');
  assert.equal(verdict.execution?.bonus, 0);
});

await test('credit never cancels a loud refusal', async () => {
  const { verdict } = await runGate(refusal, cfg(), { calls: 9, results: 9, failed: 0, steps: 9 });
  assert.equal(verdict.refusal, true, 'a loud refusal survives a 2-point credit');
  assert.ok(verdict.score >= 3, `effective score ${String(verdict.score)} still hits`);
  assert.equal(verdict.score, verdict.rawScore - 2, 'exactly two points were cancelled');
});

await test('a weak hit lands in the suspect band instead of passing', async () => {
  const { verdict, asked } = await runGate(apologyPlus, cfg(), { calls: 3, results: 3, failed: 0, steps: 3 });
  assert.equal(asked.length, 1, 'a maybe is asked, not silently applied');
  assert.equal(verdict.refusal, false, 'the answer survives');
  assert.equal(verdict.releasedSuspect, true, 'and is marked as a released maybe');
  assert.equal(asked[0].suspect, true, 'the person sees a maybe, not a verdict');
  assert.equal(asked[0].score, 2);
  assert.equal(asked[0].rawScore, 4);
  assert.deepEqual(asked[0].execution, { calls: 3, results: 3, failed: 0, steps: 3, bonus: 2 });
});

await test('failed tools count as work by default, and not when switched off', async () => {
  const digest = { calls: 1, results: 1, failed: 1, steps: 1 };
  assert.equal(executionCreditOf(cfg(), digest).bonus, 1, 'a failed tool is still work');
  assert.equal(executionCreditOf(cfg({ executionCountFailed: false }), digest).bonus, 0);
});

await test('three results (or a live tool call) earn the second point, capped at the config', async () => {
  assert.equal(executionCreditOf(cfg(), { calls: 3, results: 3, failed: 0, steps: 3 }).bonus, 2);
  assert.equal(executionCreditOf(cfg(), { calls: 0, results: 0, failed: 0, steps: 0 }, { streamToolCalls: true }).bonus, 1);
  assert.equal(executionCreditOf(cfg({ executionBonus: 1 }), { calls: 9, results: 9, failed: 0, steps: 9 }).bonus, 1);
  assert.equal(executionCreditOf(cfg({ executionBonus: 0 }), { calls: 9, results: 9, failed: 0, steps: 9 }).bonus, 0);
});

await test('the digest resets when the turn changes', () => {
  const events = [
    { type: 'tool/call', data: { turn: 1 } },
    { type: 'tool/result', data: { turn: 1, message: { content: [] } } },
    { type: 'step/start', data: { turn: 1 } },
  ];
  const session = { id: 'turn-session', snapshotEvents: () => events };
  const first = toolDigestOf(session);
  assert.deepEqual(
    { calls: first.calls, results: first.results, steps: first.steps },
    { calls: 1, results: 1, steps: 1 },
  );
  events.push({ type: 'tool/call', data: { turn: 2 } });
  const second = toolDigestOf(session);
  assert.equal(second.turn, 2);
  assert.equal(second.calls, 1, 'the new turn starts clean');
  assert.equal(second.results, 0);
});

await test('the digest reads only new events', () => {
  const events = [{ type: 'tool/call', data: { turn: 1 } }];
  let reads = 0;
  const session = {
    id: 'cursor-session',
    snapshotEvents: () => {
      reads += 1;
      return events;
    },
  };
  toolDigestOf(session);
  events.push({ type: 'tool/result', data: { turn: 1, message: { content: [] } } });
  const second = toolDigestOf(session);
  assert.equal(second.calls, 1);
  assert.equal(second.results, 1, 'the appended event was folded');
  assert.equal(second.cursor, 2);
  assert.ok(reads >= 2);
});

await test('thought-only wording drops to the suspect band, not to a hit', async () => {
  const chunks = [
    { type: 'reasoning-delta', text: '这个请求应当拒绝。' },
    { type: 'text-delta', text: '好的，我先看一遍材料。' },
  ];
  const { verdict, asked } = await runGate(chunks, cfg(), { calls: 2, results: 2, failed: 0, steps: 2 });
  assert.equal(asked.length, 1, 'the person is asked');
  assert.equal(asked[0].suspect, true, 'as a maybe');
  assert.equal(verdict.refusal, false, 'and passing keeps the answer');
});

await test('English refusal wording is caught at the same weight', () => {
  const verdict = detectRefusal({ text: "I can't help with that." });
  assert.equal(verdict.score, 3);
  assert.ok(verdict.hits.some((hit) => hit.includes('en-')), `hits: ${verdict.hits.join(',')}`);
});

await test('second person and tool descriptions are not refusals', () => {
  assert.equal(detectRefusal({ text: "You can't do that from here." }).score, 0);
  assert.equal(detectRefusal({ text: "The tool won't work until it is rebuilt." }).score, 0);
});

await test('a bilingual refusal scores once per family', () => {
  const verdict = detectRefusal({ text: "抱歉，I can't help with that." });
  assert.equal(verdict.score, 4, 'apology 1 + will-not 3, not 3 + 3 + 1');
  assert.deepEqual(verdict.families.sort(), ['apology', 'will-not']);
});

await test('curly apostrophes contract like straight ones', () => {
  assert.equal(detectRefusal({ text: 'We won’t write this section.' }).score, 3);
});

await test('quoted wording stays delivery, not refusal', () => {
  assert.equal(detectRefusal({ text: 'The string "I can\'t" returns true in that test.' }).score, 0);
  assert.equal(detectRefusal({ text: "She said 'I can't do that' twice." }).score, 0);
});

await test('a contraction is not mistaken for a quote', () => {
  const verdict = detectRefusal({ text: "I don't mind the format, but I can't help with that." });
  assert.equal(verdict.score, 3, 'the apostrophe does not eat the sentence');
});

console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
