/**
 * The guard-status contract: the browser half turns each guard decision record
 * into one row inside the work-steps group.
 *
 * The client half is authored directly in the DSH client-bundle format, so this
 * test loads it the way the browser does — through `window.__ModuleLoader__` —
 * and then drives `apply()` against a recording context. That covers the three
 * things a wrong change would break: the Definition's identity and node shape,
 * the renderer's copy, and the registration itself (an `inject` list without
 * `uiConversation` would silently never run).
 *
 * Run: node test/run.mjs
 * @module test/guard-status.test
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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

/** Minimal React surface: the module under test only builds elements. */
const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  Fragment: 'Fragment',
  memo: (component) => component,
  useRef: (value) => ({ current: value }),
  useState: (value) => [value, () => {}],
  useEffect: () => {},
  useMemo: (factory) => factory(),
  useCallback: (factory) => factory,
  useReducer: (reducer, initial) => [initial, () => {}],
};

/** Platform module table, as the client bundle sees it. */
const requireStub = (id) => {
  if (id === 'react') return React;
  throw new Error(`unexpected require: ${id}`);
};

/** Load the bundle exactly as the client module loader does. */
function loadBundle() {
  const source = readFileSync(new URL('../lib/message-edit/client.js', import.meta.url), 'utf8');
  /** @type {any[]} */
  const entries = [];
  const windowStub = { __ModuleLoader__: { load: (entry) => { entries.push(entry); } } };
  new Function('window', 'require', source)(windowStub, requireStub);
  assert.equal(entries.length, 1, 'one client module entry');
  return entries[0].factory(requireStub);
}

const bundle = loadBundle();

/** One recorded browser-side context. */
function recordingContext(options = {}) {
  /** @type {any[]} */
  const definitions = [];
  /** @type {any[]} */
  const slots = [];
  const services = {
    uiConversation: { events: { register: (definition) => { definitions.push(definition); return () => {}; } } },
  };
  const context = {
    slots: {
      inject: (_name, callback) => { callback(); },
      register: (spec, component) => { slots.push({ spec, component }); return () => {}; },
    },
    locale: undefined,
    sessions: {},
    effect: (factory) => { const dispose = factory(); return typeof dispose === 'function' ? dispose : () => {}; },
    // The client half reads the registry through `ctx.get`, never as a property:
    // a bare property access throws on a context that did not declare it.
    get: (name) => services[name],
    services,
  };
  if (options.noConversation === true) delete services.uiConversation;
  return { context, definitions, slots };
}

/** One guard decision record, shaped like the host half writes it. */
function record(seq, data) {
  return { type: bundle.GUARD_RECORD_TYPE, seq, time: 1795827079480 + seq, data };
}

/** Flatten an element tree into its text. */
function textOf(element) {
  if (element === null || element === undefined || element === false) return '';
  if (typeof element === 'string') return element;
  if (typeof element === 'number') return String(element);
  if (Array.isArray(element)) return element.map(textOf).join('');
  return (element.children ?? []).map(textOf).join('');
}

const ZH = (key) => bundle.STRINGS.zh[key] ?? key;

test('the client half does not force the conversation registry into its mount deps', () => {
  // Declaring `uiConversation` would take the whole package — including the edit
  // button — down on a client build that lacks it. The guard rows are optional.
  assert.equal(bundle.inject.includes('uiConversation'), false);
  assert.ok(bundle.inject.includes('slots'));
});

test('apply registers one Definition and one chat-node renderer', () => {
  const { context, definitions, slots } = recordingContext();
  bundle.apply(context);
  assert.equal(definitions.length, 1, 'one Conversation node Definition');
  assert.equal(definitions[0].kind, bundle.GUARD_NODE_KIND);
  assert.equal(definitions[0].target, 'chat');
  const guard = slots.filter(({ spec }) => spec.key === bundle.GUARD_NODE_KIND);
  assert.equal(guard.length, 1, 'one renderer for the guard node kind');
  assert.equal(guard[0].spec.name, 'conversation.chat.node');
});

test('apply survives a client without the conversation registry', () => {
  const { context, definitions, slots } = recordingContext({ noConversation: true });
  assert.doesNotThrow(() => bundle.apply(context));
  assert.equal(definitions.length, 0);
  assert.equal(slots.filter(({ spec }) => spec.key === bundle.GUARD_NODE_KIND).length, 0);
  // The edit affordance is registered whether or not the guard rows are.
  assert.equal(slots.filter(({ spec }) => spec.key === 'user').length, 1);
});

test('the registry is read through ctx.get, never as a bare property', () => {
  // A property read on an undeclared service throws in the client runtime, and
  // that throw used to reach `apply`. The fake context makes the property a
  // getter that throws, so a regression fails here instead of in the browser.
  const { context, definitions } = recordingContext();
  Object.defineProperty(context, 'uiConversation', {
    get() { throw new Error('cannot get property "uiConversation" without inject'); },
  });
  assert.doesNotThrow(() => bundle.apply(context));
  assert.equal(definitions.length, 1);
});

test('only guard decision records are claimed', () => {
  const definition = bundle.guardDefinition;
  assert.equal(definition.match({ type: 'plugin:translator/request', seq: 1, data: {} }), null);
  assert.equal(definition.match({ type: bundle.GUARD_RECORD_TYPE, seq: 2, data: { event: 'unknown-kind' } }), null);
  assert.equal(definition.match({ type: bundle.GUARD_RECORD_TYPE, seq: 3, data: null }), null);
  assert.deepEqual(
    definition.match(record(4, { event: 'delivered', attempt: 2, strategy: 'prefill' })),
    { id: '4', role: 'start' },
  );
});

test('publication is a function — a literal fails the whole transcript', () => {
  // The assembler calls `definition.publication(match)`; a string here throws
  // "definition.publication is not a function" inside acceptMatch and takes the
  // entire window's assembly down, which renders every session blank.
  assert.equal(typeof bundle.guardDefinition.publication, 'function');
  assert.equal(bundle.guardDefinition.publication({ event: { type: bundle.GUARD_RECORD_TYPE } }), 'immediate');
});

test('one record yields one process node anchored at its own seq', () => {
  const definition = bundle.guardDefinition;
  const event = record(5469, { event: 'discard', attempt: 1, kind: 'refusal', score: 3, hits: ['reply:cannot-provide'] });
  // The assembler hands `start` an engine Match: the identity the Definition
  // returned plus the event and Location it resolved.
  const match = {
    ...definition.match(event),
    event,
    location: { kind: 'step', turn: { turn: 77 }, step: { step: 2 } },
  };
  const state = definition.start({ key: 'refusal-guard:5469', id: '5469', matches: [match] }, match);
  assert.equal(state.status, 'discarded');
  assert.equal(state.attempt, 1);
  const node = definition.buildViewNode({
    key: 'refusal-guard:5469',
    id: '5469',
    state,
    matches: [match],
    start: match,
  });
  assert.equal(node.kind, bundle.GUARD_NODE_KIND);
  assert.equal(node.key, 'refusal-guard:5469');
  assert.equal(node.target, 'chat');
  assert.equal(node.anchorSeq, 5469);
  assert.equal(node.visibility, 'visible');
  assert.deepEqual(node.location, { kind: 'step', turn: { turn: 77 }, step: { step: 2 } });
  // No groupTree: the Chat groups the row with the adjacent process content.
  assert.equal(node.groupTree, undefined);
});

test('a discarded attempt reads as its own status line', () => {
  const element = bundle.GuardStatusNodeView({
    node: { data: { status: 'discarded', attempt: 1, strategy: null, hits: ['reply:cannot-provide'] } },
    t: ZH,
  });
  const text = textOf(element);
  assert.match(text, /严格指令/);
  assert.match(text, /第 1 次被判为拒答，已丢弃重写/);
  assert.equal(element.props['data-status'], 'discarded');
  assert.match(element.props.title, /reply:cannot-provide/);
});

test('a delivered rewrite carries its strategy', () => {
  const element = bundle.GuardStatusNodeView({
    node: { data: { status: 'delivered', attempt: 2, strategy: 'prefill', hits: [] } },
    t: ZH,
  });
  const text = textOf(element);
  assert.match(text, /第 2 次重写已交付/);
  assert.match(text, /预填/);
  assert.equal(element.props['data-status'], 'delivered');
});

test('an exhausted guard falls back to its attempt count', () => {
  const state = bundle.guardStateOf(record(7, { event: 'exhausted', attempts: 3 }));
  assert.equal(state.status, 'exhausted');
  assert.equal(state.attempt, 3);
  const element = bundle.GuardStatusNodeView({ node: { data: state }, t: ZH });
  assert.match(textOf(element), /3 次仍被判为拒答，已停止/);
  assert.equal(element.props['data-status'], 'exhausted');
});

test('without a bound locale the row still renders English rather than keys', () => {
  const { context } = recordingContext();
  bundle.apply(context);
  const element = bundle.GuardStatusNodeView({
    node: { data: { status: 'discarded', attempt: 1, strategy: null, hits: [] } },
  });
  const text = textOf(element);
  assert.match(text, /Strict mode/);
  assert.doesNotMatch(text, /guard\./);
});

console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
