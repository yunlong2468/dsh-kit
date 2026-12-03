/**
 * The user bubble's width contract.
 *
 * The shipped user-content root caps itself at `min(703 * …, 82%)` of its parent. Our row
 * also caps the stack at `min(640px, 80%)`, so the two multiplied and a message wrapped with
 * a visible gap on the right. Exactly one cap may apply, and it is ours.
 *
 * Run: node test/run.mjs
 * @module test/bubble-width.test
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

/** Minimal React surface: the bundle only builds elements. */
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

/** Load the bundle exactly as the client module loader does. */
function loadBundle() {
  const source = readFileSync(new URL('../lib/message-edit/client.js', import.meta.url), 'utf8');
  const entries = [];
  const windowStub = { __ModuleLoader__: { load: (entry) => { entries.push(entry); } } };
  new Function('window', 'require', source)(windowStub, (id) => {
    if (id === 'react') return React;
    throw new Error(`unexpected require: ${id}`);
  });
  assert.equal(entries.length, 1, 'one client module entry');
  return entries[0].factory((id) => {
    if (id === 'react') return React;
    throw new Error(`unexpected require: ${id}`);
  });
}

const bundle = loadBundle();

test('the stylesheet is reachable, so a width rule can be read', () => {
  assert.equal(typeof bundle.CSS_TEXT, 'string');
  assert.ok(bundle.CSS_TEXT.length > 1000);
});

test('the inner content cap is released inside our bubble', () => {
  const css = bundle.CSS_TEXT;
  assert.match(css, /\.dsh-me-bubble>div\{max-width:none;width:100%/, 'the shipped 82% cap is overridden');
  assert.match(css, /\.dsh-me-bubble>div>\*\{max-width:none\}/, 'and so is the cap one level deeper');
});

test('our own stack cap stays, so a bubble still cannot span the column', () => {
  assert.match(bundle.CSS_TEXT, /\.dsh-me-stack\{[^}]*max-width:min\(640px,80%\)/);
});

console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
