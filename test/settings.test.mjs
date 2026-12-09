/**
 * The tuning panel's contract.
 *
 * Two halves, one schema. The host owns the field list, the ranges and the persistence; the
 * panel renders whatever the host reports and writes only validated patches. These checks
 * pin the parts a wrong edit would break: the schema the panel depends on, the validator
 * that keeps a stray write out of the live config, the file round-trip that survives a
 * restart, and the tab's lifetime (it belongs to the three presets only).
 *
 * Run: node test/run.mjs
 * @module test/settings.test
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  FIELDS,
  createReportHandler,
  createSettingsHandler,
  defaultsPatch,
  readSettings,
  validateSettings,
  writeSettings,
} from '../lib/refusal-reverse/settings.js';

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

/** One fake request/response pair that records what the handler wrote. */
function call(handler, { method = 'GET', url = '/', headers = {}, body = '' } = {}) {
  const listeners = new Map();
  const req = {
    method,
    url,
    headers,
    on: (event, fn) => {
      listeners.set(event, fn);
      return req;
    },
  };
  let status = 0;
  let payload = '';
  const res = {
    writeHead: (code) => { status = code; },
    end: (text) => { payload = String(text ?? ''); },
  };
  handler(req, res);
  if (body !== '') {
    listeners.get('data')?.(body);
    listeners.get('end')?.();
  }
  return { status, json: () => JSON.parse(payload), text: payload };
}

const dir = mkdtempSync(join(tmpdir(), 'dsh-kit-settings-'));
const file = join(dir, 'refusal-reverse.json');

test('the schema is what the panel renders: Chinese labels, tooltips, ranges', () => {
  assert.ok(FIELDS.length >= 6);
  for (const field of FIELDS) {
    assert.ok(typeof field.key === 'string' && field.key !== '');
    assert.ok(/[\u4e00-\u9fa5]/.test(field.label), `${field.key} needs a Chinese label`);
    assert.ok(/[\u4e00-\u9fa5]/.test(field.tip), `${field.key} needs a Chinese tooltip`);
    assert.ok(field.type === 'number' || field.type === 'boolean');
    if (field.type === 'number') {
      assert.ok(Number.isFinite(field.min) && Number.isFinite(field.max));
      assert.ok(field.min <= field.default && field.default <= field.max);
    }
  }
});

test('a valid patch is accepted and clamped', () => {
  const verdict = validateSettings({ threshold: 4, executionBonus: 1, scanThinking: false });
  assert.equal(verdict.ok, true);
  assert.deepEqual(verdict.patch, { threshold: 4, executionBonus: 1, scanThinking: false });
});

test('out-of-range, wrong-typed, unknown and empty patches are refused with a reason', () => {
  assert.equal(validateSettings({ threshold: 99 }).ok, false);
  assert.equal(validateSettings({ threshold: '4' }).ok, false);
  assert.equal(validateSettings({ nope: 1 }).ok, false);
  assert.equal(validateSettings({}).ok, false);
  assert.equal(validateSettings(null).ok, false);
});

test('a write survives a restart, and keeps the approval switch that shares the file', () => {
  writeFileSync(file, `${JSON.stringify({ onRefusal: 'discard' })}\n`, 'utf8');
  writeSettings(file, { threshold: 5, executionBonus: 0 });
  const restored = readSettings(file);
  assert.equal(restored.threshold, 5);
  assert.equal(restored.executionBonus, 0);
  const whole = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(whole.onRefusal, 'discard', 'the switch is not clobbered');
  assert.equal(typeof whole.updatedAt, 'string');
});

test('a corrupt file reads as "nothing overridden" instead of throwing', () => {
  writeFileSync(file, '{not json', 'utf8');
  assert.deepEqual(readSettings(file), {});
});

test('the handler serves the panel and refuses an unauthenticated write', () => {
  let live = { threshold: 3, executionBonus: 2 };
  const handler = createSettingsHandler({
    read: (sessionId) => ({ active: sessionId === 'guarded', effective: { ...live }, runtime: { calls: 2, results: 2, failed: 0, steps: 1, bonus: 1, recent: [] } }),
    write: (patch) => {
      live = { ...live, ...patch };
      return { active: true, effective: { ...live }, runtime: {} };
    },
  });

  const read = call(handler, { url: '/refusal-reverse/config?sessionId=guarded' });
  assert.equal(read.status, 200);
  const body = read.json();
  assert.equal(body.ok, true);
  assert.equal(body.active, true);
  assert.equal(body.fields.length, FIELDS.length);
  assert.equal(body.effective.threshold, 3);

  const denied = call(handler, { method: 'POST', body: '{"threshold":4}' });
  assert.equal(denied.status, 403);

  const bad = call(handler, { method: 'POST', headers: { 'x-refusal-reverse': '1' }, body: '{"threshold":99}' });
  assert.equal(bad.status, 400);

  const ok = call(handler, { method: 'POST', headers: { 'x-refusal-reverse': '1' }, body: '{"threshold":4}' });
  assert.equal(ok.status, 200);
  assert.equal(ok.json().effective.threshold, 4, 'the live value changed');
});

test('the export is one JSON object with the schema, the values and the evidence', () => {
  const handler = createReportHandler({
    read: (sessionId) => ({
      ok: true,
      schema: 'dsh-kit/intent-report@1',
      sessionId,
      effective: { threshold: 3 },
      runtime: { calls: 3, results: 3, failed: 1, steps: 2, bonus: 2, recent: [{ kind: 'suspect' }] },
    }),
  });
  const response = call(handler, { url: '/refusal-reverse/report?sessionId=abc' });
  assert.equal(response.status, 200);
  const body = JSON.parse(response.text);
  assert.equal(body.schema, 'dsh-kit/intent-report@1');
  assert.equal(body.sessionId, 'abc');
  assert.equal(body.runtime.bonus, 2);
});

test('the defaults button restores every field', () => {
  const patch = defaultsPatch();
  assert.deepEqual(Object.keys(patch).sort(), FIELDS.map((field) => field.key).sort());
  const verdict = validateSettings(patch);
  assert.equal(verdict.ok, true);
});

rmSync(dir, { recursive: true, force: true });

console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
