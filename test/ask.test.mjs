/**
 * The approval ticket and its route: what replaces the notice when the automatic
 * rewrites run out.
 *
 * The contract worth pinning: one open ticket per session, a wait that always
 * settles (answer, timeout, abort) without leaking a timer, values used as typed,
 * and a route that refuses anything it cannot safely apply.
 *
 * Run: node test/run.mjs
 * @module test/ask.test
 */

import assert from 'node:assert/strict';
import {
  CALLER_HEADER,
  TICKET_PATH,
  createInputHandler,
  createTicketRegistry,
  limitsOf,
  normalizeInput,
  validateInput,
  POLICY_PATH,
  createPolicyHandler,
  policyPathOf,
  readPolicy,
  writePolicy,
} from '../lib/refusal-reverse/ask.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const LIMITS = { maxExtraRounds: 3, maxContextChars: 40, maxCotChars: 20, maxPrefixChars: 200 };

let passed = 0;
const failures = [];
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
    url: '/refusal-reverse/policy',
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
    body: '',
    writeHead(status) { this.status = status; },
    end(body) { this.body = body ?? ''; },
  };
}

/** Drive one answer through the handler. */
async function post(headers, body, { registry, limits = LIMITS } = {}) {
  const handler = createInputHandler({ registry, limits });
  const req = fakeRequest(headers, body);
  const res = fakeResponse();
  handler(req, res);
  req.send();
  await new Promise((resolve) => setImmediate(resolve));
  return { status: res.status, payload: res.body === '' ? undefined : JSON.parse(res.body) };
}

test('limits come from the config, with safe fallbacks', () => {
  assert.deepEqual(limitsOf({}), { maxExtraRounds: 3, maxContextChars: 4000, maxCotChars: 2000, maxPrefixChars: 4000 });
  assert.deepEqual(limitsOf({ maxExtraRounds: 1, maxContextChars: 10, maxCotChars: 5, maxPrefixChars: 30 }), {
    maxExtraRounds: 1,
    maxContextChars: 10,
    maxCotChars: 5,
    maxPrefixChars: 30,
  });
});

test('rounds beyond the cap and oversized fields are rejected, not truncated', () => {
  assert.equal(validateInput({ rounds: 2 }, LIMITS), undefined);
  assert.match(String(validateInput({ rounds: 4 }, LIMITS)), /rounds exceeds 3/);
  assert.match(String(validateInput({ rounds: -1 }, LIMITS)), /rounds must be an integer/);
  assert.match(String(validateInput({ rounds: 1.5 }, LIMITS)), /rounds must be an integer/);
  assert.match(String(validateInput({ rounds: 1, context: 'x'.repeat(41) }, LIMITS)), /context exceeds 40/);
  assert.match(String(validateInput({ rounds: 1, cot: 'y'.repeat(21) }, LIMITS)), /cot exceeds 20/);
});

test('accepted values are used as typed, trimmed and capped', () => {
  const input = normalizeInput({ rounds: 2, context: '  按图里第二段做  ', cot: '  先看材料再动手  ' }, LIMITS);
  assert.deepEqual(input, { rounds: 2, context: '按图里第二段做', cot: '先看材料再动手' });
  assert.deepEqual(normalizeInput({}, LIMITS), { rounds: 0, context: '', cot: '' });
});

test('one session has at most one open ticket', () => {
  const registry = createTicketRegistry();
  const first = registry.open('s1', { attempts: 3 });
  const again = registry.open('s1', { attempts: 3 });
  assert.equal(again.id, first.id, 'a second exhaustion joins the open form');
  assert.equal(registry.size(), 1);
  assert.equal(registry.open('s2', {}).id === first.id, false);
});

test('an answer settles the wait with the typed values', async () => {
  const registry = createTicketRegistry();
  const ticket = registry.open('s1', {});
  const waiting = ticket.wait(60000, undefined);
  assert.equal(ticket.answer({ rounds: 2, context: 'ctx', cot: 'cot' }), true);
  assert.deepEqual(await waiting, { answered: true, input: { rounds: 2, context: 'ctx', cot: 'cot' } });
  assert.equal(ticket.answer({ rounds: 1, context: '', cot: '' }), false, 'a second answer is refused');
  assert.equal(registry.size(), 0, 'the ticket leaves the table once settled');
});

test('a timeout settles the wait and closes the ticket', async () => {
  const registry = createTicketRegistry();
  const ticket = registry.open('s1', {});
  const outcome = await ticket.wait(1000, undefined);
  assert.deepEqual(outcome, { answered: false, reason: 'timeout' });
  assert.equal(ticket.state, 'closed');
  assert.equal(registry.size(), 0);
});

test('the call signal aborts the wait', async () => {
  const registry = createTicketRegistry();
  const ticket = registry.open('s1', {});
  const controller = new AbortController();
  const waiting = ticket.wait(60000, controller.signal);
  controller.abort();
  assert.deepEqual(await waiting, { answered: false, reason: 'aborted' });
  assert.equal(registry.size(), 0);
});

test('closing all tickets happens on unload', () => {
  const registry = createTicketRegistry();
  registry.open('s1', {});
  registry.open('s2', {});
  registry.closeAll('plugin unloaded');
  assert.equal(registry.size(), 0);
});

test('the route refuses a request without the caller header', async () => {
  const registry = createTicketRegistry();
  const ticket = registry.open('s1', {});
  const { status } = await post({}, JSON.stringify({ ticketId: ticket.id, rounds: 1 }), { registry });
  assert.equal(status, 403);
  assert.equal(ticket.state, 'open', 'a refused request leaves the form open');
});

test('the route reports unknown and closed tickets', async () => {
  const registry = createTicketRegistry();
  assert.equal((await post({ [CALLER_HEADER]: '1' }, JSON.stringify({ ticketId: 'nope' }), { registry })).status, 404);
  const ticket = registry.open('s1', {});
  ticket.close('timeout');
  assert.equal((await post({ [CALLER_HEADER]: '1' }, JSON.stringify({ ticketId: ticket.id }), { registry })).status, 409);
});

test('the route rejects an over-limit form with 400', async () => {
  const registry = createTicketRegistry();
  const ticket = registry.open('s1', {});
  const { status, payload } = await post(
    { [CALLER_HEADER]: '1' },
    JSON.stringify({ ticketId: ticket.id, rounds: 9 }),
    { registry },
  );
  assert.equal(status, 400);
  assert.match(String(payload.why), /rounds exceeds 3/);
  assert.equal(ticket.state, 'open');
});

test('an accepted form answers the ticket and reports the sizes', async () => {
  const registry = createTicketRegistry();
  const ticket = registry.open('s1', {});
  const waiting = ticket.wait(60000, undefined);
  const { status, payload } = await post(
    { [CALLER_HEADER]: '1' },
    JSON.stringify({ ticketId: ticket.id, rounds: 2, context: '看第二段', cot: '先确认材料' }),
    { registry },
  );
  assert.equal(status, 200);
  assert.deepEqual(payload, { ok: true, rounds: 2, contextChars: 4, cotChars: 5 });
  const outcome = await waiting;
  assert.equal(outcome.answered, true);
  assert.equal(outcome.input.rounds, 2);
});

test('the path and header stay outside the reserved subtrees', () => {
  assert.equal(TICKET_PATH, '/refusal-reverse/input');
  assert.equal(TICKET_PATH.startsWith('/api'), false);
  assert.equal(CALLER_HEADER, 'x-refusal-reverse');
});

test('a verdict ticket accepts only the two decisions', () => {
  assert.equal(validateInput({ decision: 'pass' }, LIMITS, 'verdict'), undefined);
  assert.equal(validateInput({ decision: 'discard' }, LIMITS, 'verdict'), undefined);
  assert.match(String(validateInput({ decision: 'maybe' }, LIMITS, 'verdict')), /decision must be/);
  assert.match(String(validateInput({ rounds: 1 }, LIMITS, 'verdict')), /decision must be/);
});

test('a verdict ticket normalizes to a decision and ignores the round fields', () => {
  assert.deepEqual(normalizeInput({ decision: 'pass', rounds: 3 }, LIMITS, 'verdict'), {
    rounds: 0,
    context: '',
    cot: '',
    decision: 'pass',
    prefixText: '',
    prefixStop: [],
  });
  assert.equal(normalizeInput({ decision: 'discard' }, LIMITS, 'verdict').decision, 'discard');
});

test('the route reads the ticket kind, so a verdict answer lands as a decision', async () => {
  const registry = createTicketRegistry();
  const ticket = registry.open('s-verdict', { kind: 'verdict', attempt: 1, score: 3, hits: ['reply:as-ai'] });
  const waiting = ticket.wait(5000);
  const answer = await post({ [CALLER_HEADER]: '1' }, JSON.stringify({ ticketId: ticket.id, decision: 'pass' }), { registry });
  assert.equal(answer.status, 200);
  assert.equal(answer.payload.decision, 'pass');
  const outcome = await waiting;
  assert.equal(outcome.answered, true);
  assert.equal(outcome.input.decision, 'pass');
});

test('a verdict answer that names no decision is refused and the ticket stays open', async () => {
  const registry = createTicketRegistry();
  const ticket = registry.open('s-verdict-2', { kind: 'verdict' });
  const answer = await post({ [CALLER_HEADER]: '1' }, JSON.stringify({ ticketId: ticket.id }), { registry });
  assert.equal(answer.status, 400);
  assert.match(String(answer.payload.why), /decision must be/);
  assert.equal(ticket.state, 'open');
  ticket.close('test');
});

test('a rounds ticket still validates rounds, not decisions', async () => {
  const registry = createTicketRegistry();
  const ticket = registry.open('s-rounds', { kind: 'rounds' });
  const answer = await post({ [CALLER_HEADER]: '1' }, JSON.stringify({ ticketId: ticket.id, decision: 'pass' }), { registry });
  assert.equal(answer.status, 200, 'rounds default to 0, which is valid: skip');
  assert.equal(answer.payload.rounds, 0);
  ticket.close('test');
});
test('the approval switch reads and flips through one route', async () => {
  let current = 'ask';
  let disguised = true;
  const handler = createPolicyHandler({
    read: (sessionId) => ({ onRefusal: current, anonymize: disguised, refusalAskTimeoutMs: 600000, active: sessionId === 's-guarded' }),
    write: (patch) => {
      if (patch.onRefusal !== undefined) current = patch.onRefusal;
      if (patch.anonymize !== undefined) disguised = patch.anonymize;
      return {
        ...(patch.onRefusal === undefined ? {} : { onRefusal: current }),
        ...(patch.anonymize === undefined ? {} : { anonymize: disguised }),
      };
    },
  });
  const call = async (method, headers, body) => {
    const req = fakeRequest(headers, body ?? '');
    req.method = method;
    const res = fakeResponse();
    handler(req, res);
    req.send();
    await new Promise((resolve) => setImmediate(resolve));
    return { status: res.status, payload: res.body === '' ? undefined : JSON.parse(res.body) };
  };
  const read = await call('GET', {});
  assert.equal(read.status, 200);
  assert.equal(read.payload.onRefusal, 'ask');
  assert.equal(read.payload.timeoutMs, 600000, 'the timeout rides along, so the UI can show it');
  assert.equal(read.payload.anonymize, true, 'the disguise switch reads its own field');
  assert.equal((await call('POST', {}, JSON.stringify({ onRefusal: 'discard' }))).status, 403);
  assert.equal((await call('POST', { [CALLER_HEADER]: '1' }, JSON.stringify({ onRefusal: 'maybe' }))).status, 400);
  const flipped = await call('POST', { [CALLER_HEADER]: '1' }, JSON.stringify({ onRefusal: 'discard' }));
  assert.equal(flipped.status, 200);
  assert.equal(flipped.payload.onRefusal, 'discard');
  assert.equal(current, 'discard', 'the live policy flipped, so the next call sees it');
  assert.equal((await call('PUT', { [CALLER_HEADER]: '1' }, '{}')).status, 405);
  const flippedDisguise = await call('POST', { [CALLER_HEADER]: '1' }, JSON.stringify({ anonymize: false }));
  assert.equal(flippedDisguise.status, 200);
  assert.equal(flippedDisguise.payload.anonymize, false, 'the disguise switch flips on its own');
  assert.equal(((await call('POST', { [CALLER_HEADER]: '1' }, JSON.stringify({}))).status), 400, 'an empty flip is refused');
  assert.equal(((await call('POST', { [CALLER_HEADER]: '1' }, JSON.stringify({ anonymize: 'yes' }))).status), 400);
  // The composer asks per session: only a guarded preset may show the switches.
  const guarded = await call('GET', {});
  assert.equal(guarded.payload.active, false, 'no session named: nothing shows');
  const withSession = fakeRequest({});
  withSession.method = 'GET';
  withSession.url = '/refusal-reverse/policy?sessionId=s-guarded'
  const res2 = fakeResponse()
  handler(withSession, res2)
  withSession.send()
  await new Promise((resolve) => setImmediate(resolve))
  const parsed2 = JSON.parse(res2.body)
  assert.equal(parsed2.active, true, 'a guarded session shows both switches')
  assert.equal(POLICY_PATH, '/refusal-reverse/policy');
});

test('the switch survives a restart because it is written beside the profile', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rr-policy-'));
  try {
    const file = join(dir, 'refusal-reverse.json');
    assert.equal(readPolicy(file), null, 'no file yet: the configured default wins');
    assert.equal(writePolicy(file, { onRefusal: 'discard' }), true);
    assert.deepEqual(readPolicy(file), { onRefusal: 'discard' });
    assert.equal(writePolicy(file, { onRefusal: 'ask' }), true);
    assert.deepEqual(readPolicy(file), { onRefusal: 'ask' }, 'a later write keeps the other field');
    assert.equal(writePolicy(file, { anonymize: false }), true);
    assert.deepEqual(readPolicy(file), { onRefusal: 'ask', anonymize: false }, 'both switches persist side by side');
    assert.equal(writePolicy(file, { anonymize: true }), true);
    assert.deepEqual(readPolicy(file), { onRefusal: 'ask', anonymize: true });
    assert.equal(policyPathOf({ get: () => ({ dir }) }), file, 'resolved from the profile dir');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('a verdict question and a budget question are separate tickets', () => {
  // Same session, different decisions: reusing one ticket for both would answer the
  // wrong question with the wrong form.
  const registry = createTicketRegistry();
  const verdict = registry.open('s-kinds', { kind: 'verdict' });
  const rounds = registry.open('s-kinds', { kind: 'rounds' });
  assert.notEqual(verdict.id, rounds.id);
  assert.equal(registry.openOf('s-kinds', 'verdict').id, verdict.id);
  assert.equal(registry.openOf('s-kinds', 'rounds').id, rounds.id);
  assert.equal(registry.open('s-kinds', { kind: 'verdict' }).id, verdict.id, 'same kind reuses its own');
  verdict.close('test');
  rounds.close('test');
});
test('a verdict ticket can carry the rewrite prefix typed on the card', () => {
  assert.equal(validateInput({ decision: 'discard', prefixText: '好的，', prefixStop: ['以上'] }, LIMITS, 'verdict'), undefined);
  assert.match(String(validateInput({ decision: 'discard', prefixText: 'x'.repeat(201) }, LIMITS, 'verdict')), /prefixText exceeds 200/);
  assert.match(String(validateInput({ decision: 'discard', prefixStop: [1] }, LIMITS, 'verdict')), /prefixStop must be/);
  const input = normalizeInput({ decision: 'discard', prefixText: '好的，', prefixStop: [' 以上 ', ''] }, LIMITS, 'verdict');
  assert.equal(input.decision, 'discard');
  assert.equal(input.prefixText, '好的，');
  assert.deepEqual(input.prefixStop, ['以上'], 'trimmed, empty entries dropped');
  assert.equal(normalizeInput({ decision: 'pass' }, LIMITS, 'verdict').prefixText, '');
});
await Promise.all(pending);
console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
