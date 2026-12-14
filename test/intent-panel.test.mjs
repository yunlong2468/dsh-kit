/**
 * The tuning tab: who sees it, where its hover card goes, and what it renders.
 *
 * The tab lives in the same conversation view list as 对话 / 轨迹 / 统计, but only while the
 * open session runs under one of the guarded presets — the list itself carries no session
 * context, so the entry is added and removed as the session changes. The hover card must
 * appear within 1.8 s next to the pointer (spec), which is why its delay and placement are
 * pure values a test can check without a browser.
 *
 * Run: node test/run.mjs
 * @module test/intent-panel.test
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

/** Load the bundle exactly as the client module loader does. */
function loadBundle() {
  const source = readFileSync(new URL('../lib/message-edit/client.js', import.meta.url), 'utf8');
  const entries = [];
  const windowStub = { __ModuleLoader__: { load: (entry) => { entries.push(entry); } } };
  new Function('window', 'require', source)(windowStub, requireStub);
  assert.equal(entries.length, 1, 'one client module entry');
  return entries[0].factory(requireStub);
}

const bundle = loadBundle();

test('the hover card appears within 1.8 s of the pointer resting', () => {
  assert.equal(bundle.INTENT_TIP_DELAY_MS, 900);
  assert.ok(bundle.INTENT_TIP_DELAY_MS <= 1800);
});

test('the card sits below-right of the pointer and flips inside the window', () => {
  assert.deepEqual(bundle.tipPosition(100, 100, 1280, 800), { left: 114, top: 118 });
  // Near the right edge it moves back instead of overflowing.
  const right = bundle.tipPosition(1260, 100, 1280, 800);
  assert.ok(right.left + 300 <= 1280, `left ${String(right.left)}`);
  // Near the bottom edge it moves up.
  const bottom = bundle.tipPosition(100, 790, 1280, 800);
  assert.ok(bottom.top + 96 <= 800, `top ${String(bottom.top)}`);
  // Never negative.
  assert.deepEqual(bundle.tipPosition(-50, -50, 1280, 800), { left: 8, top: 8 });
});

test('the tab is the fourth one and carries the Chinese label', () => {
  const spec = bundle.intentTabSpec();
  assert.equal(spec.name, 'conversation.view');
  assert.equal(spec.id, 'intent-settings');
  assert.equal(spec.order, 300, 'after 对话(0), 轨迹 and 统计');
  assert.equal(spec.label(), '意图识别配置');
});

test('the tab follows the guarded-preset flag only', () => {
  assert.equal(bundle.shouldShowIntentTab({ ok: true, active: true }), true);
  assert.equal(bundle.shouldShowIntentTab({ ok: true, active: false }), false);
  assert.equal(bundle.shouldShowIntentTab({ ok: false, active: true }), false);
  assert.equal(bundle.shouldShowIntentTab(undefined), false);
});

test('the host width strip is hidden while this view is open', () => {
  // 轨迹 and 统计 have no resize strip; neither should the tuning tab. The rule is scoped with
  // :has() to the panel's own presence, and matches the hashed CSS-module class name.
  const css = String(bundle.CSS_TEXT);
  assert.match(css, /body:has\(\.dsh-ri-panel\) \[class\*="widthHandle"\]\{[^}]*display:none/, 'strip hidden while the panel is mounted');
  assert.match(css, /!important/, 'wins over the module rule');
});

test('the panel never extends into the host resize strip', () => {
  // The transcript column has a 10 px col-resize strip 24 px outside it (dragging it changes
  // the content width, and the composer with it). A panel wider than the column parks its own
  // border beside that strip, so hovering the border starts a drag — which is exactly what a
  // person reported. The panel must therefore track the column, not set its own 860 px cap.
  const css = String(bundle.CSS_TEXT);
  const panelRule = /\.dsh-ri-panel\{([\s\S]*?)\}/.exec(css);
  assert.ok(panelRule, 'the panel rule exists');
  const body = panelRule[1];
  assert.match(body, /width:100%/, 'fills the column');
  assert.match(body, /max-width:100%/, 'adds no cap of its own');
  assert.doesNotMatch(body, /max-width:8\d\dpx/, 'no wide fixed cap');
});

test('the boolean control is the composer switch, not a pill', () => {
  // Same 34×18 track, same 14 px knob, same data-on contract: the panel must read as the
  // same kind of control as 审批 / 伪装.
  const field = { key: 'executionCountFailed', label: '失败工具也算执行', tip: '提示', type: 'boolean', default: true };
  const rendered = bundle.IntentField({ field, value: true, onChange: () => {} });
  const valueCell = rendered.children.find((child) => child?.props?.className === 'dsh-ri-value');
  assert.ok(valueCell, 'the row has a value cell');
  const control = valueCell.children[0];
  assert.equal(control.props.className, 'dsh-ri-switch');
  assert.equal(control.props['data-on'], 'true');
  assert.equal(control.props.role, 'switch');
  assert.equal(control.children[0].props.className, 'dsh-ri-switchKnob');
  assert.equal(valueCell.children[1].children[0], '开');
  const off = bundle.IntentField({ field, value: false, onChange: () => {} });
  const offCell = off.children.find((child) => child?.props?.className === 'dsh-ri-value');
  assert.equal(offCell.children[0].props['data-on'], 'false');
  assert.equal(offCell.children[1].children[0], '关');
});

test('panel classes never collide with the guard/verdict styles', () => {
  // The settings panel's first CSS reused .dsh-ri-row / .dsh-ri-label / .dsh-ri-card — names
  // the settled verdict row and the open ticket card already own. The later rules won, so a
  // "released" row rendered with space-between, 13px labels and card padding. Every panel
  // class now carries a p-infix; this test keeps them from colliding again.
  const css = String(bundle.CSS_TEXT);
  const panelAt = css.indexOf('.dsh-ri-panel{');
  assert.ok(panelAt > 0, 'panel styles exist');
  const before = css.slice(0, panelAt);
  const panel = css.slice(panelAt);
  const classesOf = (source) => new Set((source.match(/\.[a-z][a-z0-9-]*/g) ?? []).map((token) => token.slice(1)));
  const owned = classesOf(before);
  const clashing = [...classesOf(panel)].filter((name) => owned.has(name));
  assert.deepEqual(clashing, [], 'panel classes overlap existing styles');
  // And the row/label names the settled verdict row owns stay untouched by the panel.
  for (const name of ['dsh-ri-row', 'dsh-ri-label', 'dsh-ri-card']) {
    assert.equal(panel.includes(`.${name}{`), false, `${name} is not redefined by the panel`);
  }
});

test('the panel draws its own boundaries, with fallback colours', () => {
  // The first render had no visible edges: the theme variables the classes referenced are not
  // defined on this view, so borders and backgrounds resolved to nothing. Every rule below
  // carries a literal fallback, and the container itself is bordered — a person must be able
  // to see where the panel starts and ends.
  const css = String(bundle.CSS_TEXT);
  assert.match(css, /\.dsh-ri-panel\{[^}]*border:1px solid/, 'the container has a border');
  assert.match(css, /\.dsh-ri-panel\{[^}]*border-radius/, 'and a rounded edge');
  assert.match(css, /\.dsh-ri-pcard\{[^}]*border:1px solid/, 'each section has a border');
  assert.match(css, /\.dsh-ri-prow \+ \.dsh-ri-prow\{[^}]*border-top/, 'rows are separated');
  assert.match(css, /\.dsh-ri-mono\{[^}]*border:1px solid/, 'the mono blocks are bounded');
  const fallbacks = css.match(/var\(--dsw-alias-[a-z-]+, ?[^)]+\)/g) ?? [];
  assert.ok(fallbacks.length >= 10, `every theme colour has a fallback (found ${String(fallbacks.length)})`);
});

test('the bundle still loads and ships the panel styles', () => {
  const css = String(bundle.CSS_TEXT);
  for (const className of ['.dsh-ri-panel', '.dsh-ri-pcard', '.dsh-ri-tipf', '.dsh-ri-number', '.dsh-ri-toggle']) {
    assert.ok(css.includes(className), `${className} is styled`);
  }
});

test('the panel actually renders (a blank tab is the failure this catches)', () => {
  // The first version of the panel rendered nothing: a helper it called lived inside apply,
  // so the view threw on its first render and the tab body stayed blank — with no error in
  // any log. Rendering it here against a stubbed React keeps that from shipping again.
  const slots = [];
  const context = {
    slots: {
      inject: (_name, callback) => callback(),
      register: (spec) => { slots.push(spec); return () => {}; },
    },
    locale: undefined,
    sessions: {},
    effect: (factory) => { const dispose = factory(); return typeof dispose === 'function' ? dispose : () => {}; },
    get: (name) => (name === 'uiConversation' ? { events: { register: () => () => {} } } : undefined),
  };
  bundle.apply(context);
  const panel = bundle.IntentSettingsPanel();
  assert.ok(panel !== null && panel !== undefined, 'panel returns an element');
  const rendered = JSON.stringify(panel);
  for (const section of ['判定参数', '执行证据（当前会话）', '开发者信息']) {
    assert.ok(rendered.includes(section), `section "${section}" present`);
  }
  assert.equal(bundle.IntentTabGate(), null, 'the gate itself renders nothing');
  assert.ok(slots.some((spec) => spec.id === 'intent-tab-gate'), 'gate is registered on the dock');
});

console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
