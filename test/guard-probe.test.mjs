/**
 * The guard-probe route contract: one request appends one decision record.
 *
 * The route exists so a person can make the work-steps row appear without waiting
 * for the guard to judge a real reply. What must hold: the header guard, the record
 * shape the client Definition understands, the session it targets, and that a
 * missing session is reported instead of thrown.
 *
 * Run: node test/run.mjs
 * @module test/guard-probe.test
 */

import assert from 'node:assert/strict';
import { GUARD_RECORD_TYPE, PROBE_PATH, createGuardProbeHandler } from '../lib/message-edit/probe.js';

let passed = 0;
const failures = [];
/** Every registered check; awaited before the summary so a failure still fails the run. */
const pending = [];
/**
 * Register and run one check.
 * @param {string} name - what it proves.
 * @param {() => Promise<void> | void} fn - body.
 */
function test(name, fn) {
  pending.push(
    Promise.resolve()
      .then(fn)
      .then(() => {
        passed += 1;
        console.log(`ok   ${name}`);
      })
      .catch((error) => {
        failures.push(name);
        console.error(`FAIL ${name}: ${error.message}`);
      }),
  );
}

/** A request stand-in with just the event API the handler uses. */
function fakeRequest(headers, body) {
  const handlers = new Map();
  return {
    headers,
    on(event, handler) { handlers.set(event, handler); return this; },
    send() {
      handlers.get('data')?.(body);
      handlers.get('end')?.();
    },
  };
}

/** A response stand-in that records what the handler wrote. */
function fakeResponse() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers) { this.status = status; this.headers = headers ?? {}; },
    end(body) { this.body = body ?? ''; },
  };
}

/** One flush of the microtask queue plus timers, enough for the async body. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** Two live sessions, the newer one winning the default selection. */
function fakeSessions() {
  const older = { id: 'session-old', seq: 10 };
  const newer = { id: 'session-new', seq: 99 };
  return {
    get: (id) => [older, newer].find((session) => session.id === id),
    list: () => [older, newer],
  };
}

/** Drive one request through the handler and resolve with what happened. */
async function call(headers, body, { sessions = fakeSessions() } = {}) {
  const appended = [];
  const handler = createGuardProbeHandler({
    resolveSessions: () => sessions,
    appendRecord: (session, record) => { appended.push({ session, record }); },
  });
  const req = fakeRequest(headers, body);
  const res = fakeResponse();
  handler(req, res);
  req.send();
  await flush();
  return { res, appended, payload: res.body === '' ? undefined : JSON.parse(res.body) };
}

test('the probe path stays outside /api', () => {
  assert.equal(PROBE_PATH, '/message-edit/guard-probe');
  assert.equal(PROBE_PATH.startsWith('/api'), false);
});

test('a request without the caller header is refused and appends nothing', async () => {
  const { res, appended } = await call({}, '{}');
  assert.equal(res.status, 403);
  assert.equal(appended.length, 0);
});

test('a delivered probe appends one record the client Definition renders', async () => {
  const { res, appended } = await call(
    { 'x-message-edit': '1' },
    JSON.stringify({ event: 'delivered', attempt: 2, strategy: 'prefill' }),
  );
  assert.equal(res.status, 200);
  assert.equal(appended.length, 1);
  const { record, session } = appended[0];
  assert.equal(GUARD_RECORD_TYPE, 'plugin:dsh-kit/refusal-reverse');
  assert.equal(session.id, 'session-new', 'the newest live session is the default target');
  assert.equal(record.event, 'delivered');
  assert.equal(record.attempt, 2);
  assert.equal(record.strategy, 'prefill');
  assert.deepEqual(record.hits, ['probe']);
  assert.equal(record.probe, true, 'a probe must be distinguishable from a real decision');
  assert.equal(JSON.parse(res.body).ok, true);
});

test('the decision kind maps to the three events the guard writes', async () => {
  const discard = await call({ 'x-message-edit': '1' }, JSON.stringify({ event: 'discard', attempt: 1 }));
  assert.equal(discard.appended[0].record.event, 'discard');
  const exhausted = await call({ 'x-message-edit': '1' }, JSON.stringify({ event: 'exhausted', attempt: 3 }));
  assert.equal(exhausted.appended[0].record.event, 'exhausted');
  const unknown = await call({ 'x-message-edit': '1' }, JSON.stringify({ event: 'whatever' }));
  assert.equal(unknown.appended[0].record.event, 'delivered', 'unknown kinds fall back to delivered');
  assert.equal(unknown.appended[0].record.attempt, 1, 'an unusable attempt falls back to 1');
  assert.equal(unknown.appended[0].record.strategy, 'reframe');
});

test('an explicit session id targets that session', async () => {
  const { appended } = await call(
    { 'x-message-edit': '1' },
    JSON.stringify({ sessionId: 'session-old' }),
  );
  assert.equal(appended[0].session.id, 'session-old');
});

test('no live session answers 500 instead of throwing', async () => {
  const { res, appended } = await call(
    { 'x-message-edit': '1' },
    '{}',
    { sessions: { get: () => undefined, list: () => [] } },
  );
  assert.equal(res.status, 500);
  assert.equal(appended.length, 0);
  assert.match(JSON.parse(res.body).why, /no live session/);
});

test('a write failure answers 500 with the reason', async () => {
  const handler = createGuardProbeHandler({
    resolveSessions: () => ({ get: () => undefined, list: () => [{ id: 's', seq: 1 }] }),
    appendRecord: () => { throw new Error('store is read-only'); },
  });
  const req = fakeRequest({ 'x-message-edit': '1' }, '{}');
  const res = fakeResponse();
  handler(req, res);
  req.send();
  await flush();
  assert.equal(res.status, 500);
  assert.match(JSON.parse(res.body).why, /read-only/);
});

await Promise.all(pending);
console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
