/**
 * The disguise plugin: identity headers out of provider requests, switched per session.
 *
 * These tests pin the two things that broke during the bisection: which headers count as
 * identity, and that only the configured presets are served.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  apply,
  CALLER_HEADER,
  DISGUISE_PATH,
  IDENTITY_HEADERS,
  NEUTRAL_USER_AGENT,
  anonymizeHeaders,
  createHandler,
  normalizeConfig,
  readState,
  writeState,
} from '../lib/disguise/index.js';

const pending = [];
let failed = 0;
/** @param {string} name - case name. @param {() => any} body - test body. */
function test(name, body) {
  pending.push(Promise.resolve().then(body).then(
    () => console.log(`ok   ${name}`),
    (error) => { console.log(`FAIL ${name}: ${error?.message ?? error}`); failed += 1; process.exitCode = 1; },
  ));
}

/** A request stand-in the handler can read. */
function fakeRequest(headers, body, url = DISGUISE_PATH) {
  const handlers = new Map();
  return {
    method: 'GET',
    url,
    headers,
    on(event, handler) { handlers.set(event, handler); return this; },
    send() {
      handlers.get('data')?.(body ?? '');
      handlers.get('end')?.();
    },
  };
}

/** A response stand-in that records what the handler wrote. */
function fakeResponse() {
  return {
    status: 0,
    body: '',
    writeHead(status) { this.status = status; },
    end(body) { this.body = body ?? ''; },
  };
}

test('the harness identity headers are exactly the ones bisected', () => {
  assert.deepEqual([...IDENTITY_HEADERS].sort(), ['x-deepseek-harness-session-id', 'x-deepseek-harness-user-id']);
  assert.equal(NEUTRAL_USER_AGENT, 'curl/8.5.0');
});

test('one header map loses the identity and keeps the credential', () => {
  const cleaned = anonymizeHeaders({
    'content-type': 'application/json',
    'user-agent': 'dsh/0.2.2 (win32; x64)',
    'x-deepseek-harness-session-id': 'abc',
    'x-deepseek-harness-user-id': 'u1',
    'x-api-key': 'sk-secret',
    accept: 'text/event-stream',
  });
  assert.equal(cleaned['user-agent'], NEUTRAL_USER_AGENT);
  assert.equal(cleaned['x-deepseek-harness-session-id'], undefined);
  assert.equal(cleaned['x-deepseek-harness-user-id'], undefined);
  assert.equal(cleaned['x-api-key'], 'sk-secret');
  assert.equal(cleaned.accept, 'text/event-stream');
  // `new Headers()` lowercases on the way in, so name matching must be case-insensitive.
  const mixed = anonymizeHeaders({ 'User-Agent': 'dsh', 'X-DeepSeek-Harness-User-Id': 'u', keep: '1' });
  assert.deepEqual(Object.keys(mixed).sort(), ['keep', 'user-agent']);
  assert.equal(anonymizeHeaders({ 'user-agent': 'x' }, { userAgent: '' })['user-agent'], undefined);
});

test('config keeps its own presets and defaults the rest', () => {
  const defaults = normalizeConfig(undefined);
  assert.deepEqual(defaults.presets, ['strict', 'ptc-unrestricted', 'cordis-unrestricted']);
  assert.equal(defaults.enabled, true);
  const custom = normalizeConfig({ presets: ['only-this'], enabled: false, userAgent: '', drop: ['x-one'] });
  assert.deepEqual(custom.presets, ['only-this']);
  assert.equal(custom.enabled, false);
  assert.equal(custom.userAgent, '');
  assert.deepEqual(custom.drop, ['x-one']);
});

test('the switch reports and flips through its own route, per session', async () => {
  let enabled = true;
  const handler = createHandler({
    read: (sessionId) => ({ enabled, active: sessionId === 's-served' }),
    write: (patch) => { enabled = patch.enabled; return { enabled }; },
  });
  const call = async (method, headers, body, url) => {
    const req = fakeRequest(headers, body, url);
    req.method = method;
    const res = fakeResponse();
    handler(req, res);
    req.send();
    await new Promise((resolve) => setImmediate(resolve));
    return { status: res.status, payload: res.body === '' ? undefined : JSON.parse(res.body) };
  };
  assert.equal(DISGUISE_PATH, '/disguise/policy');
  const served = await call('GET', {}, '', `${DISGUISE_PATH}?sessionId=s-served`);
  assert.equal(served.payload.active, true, 'a served session shows the switch');
  assert.equal(served.payload.enabled, true);
  const other = await call('GET', {}, '', `${DISGUISE_PATH}?sessionId=s-other`);
  assert.equal(other.payload.active, false, 'any other session hides it');
  const bare = await call('GET', {});
  assert.equal(bare.payload.active, false, 'no session named: hidden');
  assert.equal((await call('POST', {}, JSON.stringify({ enabled: false }))).status, 403, 'needs the caller header');
  assert.equal((await call('POST', { [CALLER_HEADER]: '1' }, JSON.stringify({ enabled: 'yes' }))).status, 400);
  const flipped = await call('POST', { [CALLER_HEADER]: '1' }, JSON.stringify({ enabled: false }));
  assert.equal(flipped.status, 200);
  assert.equal(flipped.payload.enabled, false, 'the flip is applied to the next request');
  assert.equal(enabled, false);
  assert.equal((await call('PUT', { [CALLER_HEADER]: '1' }, '{}')).status, 405);
});

test('the switch survives a restart in its own file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'disguise-'));
  try {
    const file = join(dir, 'disguise.json');
    assert.equal(readState(file), null, 'no file yet: the configured default wins');
    assert.equal(writeState(file, { enabled: false }), true);
    assert.deepEqual(readState(file), { enabled: false });
    assert.equal(writeState(file, { enabled: true }), true);
    assert.deepEqual(readState(file), { enabled: true });
    const written = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(written.version, 1);
    assert.equal(typeof written.updatedAt, 'string');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('apply mounts the rewriter and the route, and returns nothing', () => {
  // A returned object is read by the loader as a child-plugin table, which marks the
  // plugin "not running" instead of active — that is what this pins.
  const calls = [];
  const ctx = {
    get: (name) => {
      if (name === 'profileContext') return { dir: 'C:/tmp/profile' };
      if (name === 'sessions') return { get: () => undefined };
      if (name === 'agentPresets') return { presetForSession: () => 'cordis-unrestricted' };
      return undefined;
    },
    effect: (fn, label) => { calls.push(label); return fn(); },
    inject: (names, cb) => {
      calls.push(names.join(','));
      cb({
        effect: (fn, label) => { calls.push(label); return fn(); },
        webServer: { register: (row) => { calls.push(row.path); return () => {}; } },
      });
    },
  };
  const result = apply(ctx, { enabled: true });
  assert.equal(result, undefined, 'apply must not return a value');
  assert.ok(calls.includes('disguise: request rewriter'), 'the rewriter is mounted');
  assert.ok(calls.includes('/disguise/policy'), 'the switch route is registered');
});

await Promise.all(pending);
console.log(`\n${String(pending.length - failed)} passed, ${String(failed)} failed`);
