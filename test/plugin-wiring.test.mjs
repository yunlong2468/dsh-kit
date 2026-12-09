/**
 * Both halves must wire themselves up, and a failure to do so must be visible here.
 *
 * This test exists because of a shipped bug: the tuning panel's insert landed inside
 * `if (cfg.onExhausted === 'ask')`, so the settings/report handlers were scoped to that branch
 * and the route registration could not see them. The plugin still logged `apply`, the guard
 * still worked, and the only symptom was two missing UI controls — nothing failed loudly.
 *
 * So: call the real `apply` on both sides and assert the *registrations* exist — four host
 * routes, and the composer switches plus the tab controller on the client.
 *
 * Run: node test/run.mjs
 * @module test/plugin-wiring.test
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { apply as applyHost } from '../lib/refusal-reverse/index.js';
import { apply as applyDisguise } from '../lib/disguise/index.js';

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

const dir = mkdtempSync(join(tmpdir(), 'dsh-kit-wiring-'));

/** A host context that records route registrations. */
function hostContext() {
  /** @type {string[]} */
  const routes = [];
  /** @type {string[]} */
  const listeners = [];
  const webServer = {
    register: ({ path }) => {
      routes.push(path);
      return () => {};
    },
  };
  const session = { id: 'session-wiring', snapshotEvents: () => [], preset: 'strict' };
  const context = {
    get: (name) => {
      if (name === 'profileContext') return { dir };
      if (name === 'webServer') return webServer;
      if (name === 'sessions') return { get: () => session };
      if (name === 'llm') return { stream: async function* empty() {} };
      return undefined;
    },
    effect: (factory) => {
      const dispose = factory();
      return typeof dispose === 'function' ? dispose : () => {};
    },
    inject: (names, callback) => {
      if (!Array.isArray(names) || !names.includes('webServer')) return () => {};
      return callback({
        webServer,
        get: (name) => (name === 'webServer' ? webServer : undefined),
        effect: (factory) => {
          const dispose = factory();
          return typeof dispose === 'function' ? dispose : () => {};
        },
      });
    },
    on: (event, _handler, options) => {
      listeners.push(options?.global === true ? `${event}:global` : event);
      return () => {};
    },
    server: undefined,
  };
  return { context, routes, listeners };
}

test('the host half registers all four routes', () => {
  const { context, routes } = hostContext();
  const returned = applyHost(context, { presets: ['strict'], onRefusal: 'ask' });
  assert.equal(returned, undefined, 'apply must not return a plugin table');
  for (const path of [
    '/refusal-reverse/input',
    '/refusal-reverse/policy',
    '/refusal-reverse/config',
    '/refusal-reverse/report',
  ]) {
    assert.ok(routes.includes(path), `route ${path} registered (got ${routes.join(', ')})`);
  }
});

test('the host half listens to the model stream globally', () => {
  const { context, listeners } = hostContext();
  applyHost(context, { presets: ['strict'] });
  assert.ok(listeners.some((entry) => entry.startsWith('llm/stream')), `listeners: ${listeners.join(', ')}`);
});

test('the disguise half registers its own route', () => {
  const { context, routes } = hostContext();
  applyDisguise(context, { enabled: true });
  assert.ok(routes.includes('/disguise/policy'), `routes: ${routes.join(', ')}`);
});

/** Minimal React surface for the client bundle. */
const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  Fragment: 'Fragment',
  memo: (component) => component,
  useRef: (value) => ({ current: value }),
  useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
  useEffect: () => {},
  useMemo: (factory) => factory(),
  useCallback: (factory) => factory,
  useReducer: (reducer, initial) => [initial, () => {}],
};
const requireStub = (id) => {
  if (id === 'react') return React;
  throw new Error(`unexpected require: ${id}`);
};

/** Load the client bundle and apply it to a recording context. */
function applyClient() {
  const source = readFileSync(new URL('../lib/message-edit/client.js', import.meta.url), 'utf8');
  const entries = [];
  const windowStub = { __ModuleLoader__: { load: (entry) => { entries.push(entry); } } };
  new Function('window', 'require', source)(windowStub, requireStub);
  const bundle = entries[0].factory(requireStub);
  /** @type {any[]} */
  const slots = [];
  /** @type {any[]} */
  const definitions = [];
  const services = {
    uiConversation: { events: { register: (definition) => { definitions.push(definition); return () => {}; } } },
  };
  const context = {
    slots: {
      inject: (_name, callback) => callback(),
      register: (spec, component) => { slots.push({ spec, component }); return () => {}; },
    },
    locale: undefined,
    sessions: {},
    effect: (factory) => { const dispose = factory(); return typeof dispose === 'function' ? dispose : () => {}; },
    get: (name) => services[name],
  };
  bundle.apply(context);
  return { bundle, slots, definitions };
}

test('the client half registers the composer switches and the tab controller', () => {
  const { slots } = applyClient();
  const ids = slots.map(({ spec }) => String(spec.id ?? '')).filter((id) => id !== '');
  for (const id of ['refusal-policy', 'refusal-disguise', 'refusal-session-capture', 'intent-tab-gate']) {
    assert.ok(ids.includes(id), `${id} registered (got ${ids.join(', ')})`);
  }
});

test('the client half still registers the guard rows', () => {
  const { slots, definitions } = applyClient();
  const kinds = slots.map(({ spec }) => String(spec.key ?? ''));
  assert.ok(kinds.includes('refusal-guard'), 'guard row renderer');
  assert.ok(definitions.some((definition) => definition.kind === 'refusal-guard'), 'guard row definition');
});

rmSync(dir, { recursive: true, force: true });

console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
