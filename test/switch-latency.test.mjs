/**
 * The three guarded controls must be there on the first paint: approval switch, disguise
 * switch and the 意图识别配置 tab.
 *
 * Measured before 1.30.0 (debug.log timeline, 2026-12-17 13:10):
 *   session-captured           13:10:08.237
 *   host guarded-check true    13:10:09.848   → approval/disguise switches after ~1.6 s
 *   intent-tab-registered      13:10:11.266   → tab after ~3.0 s
 * because the host session registry needs ~1.5 s to hydrate a switched-in session and the
 * client only learned "guarded" through the policy route (retry 800 ms / poll 3 s).
 *
 * Since 1.30.0 the controls read the session-scope slot's own `useProjection('agentPreset')`:
 * the host-computed projection is already on the frame when the composer renders, so the
 * switch paints / the tab registers in the same commit. The policy route is still asked in
 * the background to confirm the switch value; only when the projection is unavailable
 * (`unknown`) does the old host-confirmed path apply (with a faster retry schedule).
 *
 * Harness: a tiny stateful React stand-in drives the real exported components; fetch is a
 * controllable stub. No browser, no timers waited on.
 *
 * Run: node test/run.mjs
 * @module test/switch-latency.test
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let passed = 0;
const failures = [];
/**
 * Register and run one check.
 * @param {string} name - what it proves.
 * @param {() => Promise<void> | void} fn - body.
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

// ── tiny stateful React ──────────────────────────────────────────────────────
let currentHooks = null;
let hookIndex = 0;
let pendingEffects = [];
let dirty = false;

const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  Fragment: 'Fragment',
  memo: (c) => c,
  useState(init) {
    const i = hookIndex++;
    if (!(i in currentHooks)) currentHooks[i] = typeof init === 'function' ? init() : init;
    const set = (value) => {
      const next = typeof value === 'function' ? value(currentHooks[i]) : value;
      if (!Object.is(next, currentHooks[i])) { currentHooks[i] = next; dirty = true; }
    };
    return [currentHooks[i], set];
  },
  useRef(init) {
    const i = hookIndex++;
    if (!(i in currentHooks)) currentHooks[i] = { current: init };
    return currentHooks[i];
  },
  useEffect(fn, deps) {
    const i = hookIndex++;
    const prev = currentHooks[i];
    const changed = prev === undefined || deps === undefined || prev.deps === undefined
      || deps.length !== prev.deps.length || deps.some((d, k) => !Object.is(d, prev.deps[k]));
    if (changed) pendingEffects.push({ i, fn, deps });
  },
  useMemo: (f) => f(),
  useCallback: (f) => f,
  useReducer: (reducer, init) => [init, () => {}],
};

/** Load the real client bundle through the module-loader shim. */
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

/**
 * Mount a component with hook state kept across renders.
 * @param {Function} Component - function component.
 * @param {object} props - first props.
 */
function mount(Component, props) {
  const inst = { hooks: [], props, tree: undefined };
  inst.render = () => {
    for (let pass = 0; pass < 10; pass += 1) {
      dirty = false;
      pendingEffects = [];
      currentHooks = inst.hooks;
      hookIndex = 0;
      inst.tree = Component(inst.props);
      const effects = pendingEffects;
      pendingEffects = [];
      for (const fx of effects) {
        inst.hooks[fx.i] = { deps: fx.deps };
        fx.fn();
      }
      if (!dirty) break;
    }
    return inst.tree;
  };
  inst.setProps = (next) => { inst.props = { ...inst.props, ...next }; };
  return inst;
}

// ── controllable fetch ───────────────────────────────────────────────────────
let fetchCalls = [];
let pendingResponses = [];
globalThis.fetch = (url, init) => {
  fetchCalls.push(String(url));
  return new Promise((resolve) => {
    pendingResponses.push({ url: String(url), init, resolve });
  });
};
/** Settle every waiting fetch with a payload (json object). */
async function respondAll(payload) {
  const waiting = pendingResponses.splice(0);
  for (const w of waiting) w.resolve({ ok: true, status: 200, json: async () => payload });
  for (let n = 0; n < 4; n += 1) await Promise.resolve();
}

/** Fresh module-level cache for every check. */
function reset(activeSessionId = 's-guarded') {
  bundle.setTestHooks({ activeSession: () => activeSessionId, resetCaches: true });
  fetchCalls = [];
  pendingResponses = [];
}

const projection = (preset) => ({ useProjection: (key) => (key === 'agentPreset' ? preset : undefined) });

await test('the projection hook classifies our presets, other presets, and an absent projection', () => {
  reset();
  for (const preset of ['strict', 'ptc-unrestricted', 'cordis-unrestricted']) {
    assert.equal(bundle.useGuardedPreset(projection(preset)), 'guarded', preset);
  }
  assert.equal(bundle.useGuardedPreset(projection('ptc')), 'other');
  assert.equal(bundle.useGuardedPreset(projection('standard')), 'other');
  assert.equal(bundle.useGuardedPreset(projection(null)), 'other');
  assert.equal(bundle.useGuardedPreset(projection(undefined)), 'unknown');
  assert.equal(bundle.useGuardedPreset({}), 'unknown');
  assert.equal(bundle.useGuardedPreset(undefined), 'unknown');
  assert.equal(bundle.useGuardedPreset({ useProjection: () => { throw new Error('boom'); } }), 'unknown');
});

await test('approval switch: painted on the first pass from the projection, while the host is still hydrating', async () => {
  reset();
  const t0 = performance.now();
  const inst = mount(bundle.PolicySwitch, projection('cordis-unrestricted'));
  const tree = inst.render();
  const elapsed = performance.now() - t0;
  assert.ok(tree !== null && tree !== undefined, 'switch is rendered without waiting for any fetch');
  assert.equal(tree.type, bundle.PolicySwitchView);
  assert.equal(tree.props.asking, true, 'default standing policy: ask');
  assert.ok(elapsed < 100, `first paint took ${elapsed.toFixed(1)} ms (budget 100 ms)`);
  assert.ok(fetchCalls.some((u) => u.startsWith('/refusal-reverse/policy?sessionId=s-guarded')), 'policy route asked in the background');
  // the host answer arrives later (hydrated): it confirms the value, no extra render needed for correctness
  await respondAll({ ok: true, active: true, onRefusal: 'discard' });
  inst.render();
  assert.equal(inst.tree.props.asking, false, 'host answer updates the switch (discard = not asking)');
});

await test('disguise switch: painted on the first pass from the projection', async () => {
  reset();
  const t0 = performance.now();
  const inst = mount(bundle.DisguiseSwitch, projection('strict'));
  const tree = inst.render();
  const elapsed = performance.now() - t0;
  assert.ok(tree !== null && tree !== undefined);
  assert.equal(tree.type, bundle.DisguiseSwitchView);
  assert.equal(tree.props.on, true);
  assert.ok(elapsed < 100, `first paint took ${elapsed.toFixed(1)} ms (budget 100 ms)`);
  await respondAll({ ok: true, active: true, enabled: false });
  inst.render();
  assert.equal(inst.tree.props.on, false, 'host answer settles the real value');
});

await test('a definite non-guarded projection hides both switches and never asks the host', () => {
  reset();
  const a = mount(bundle.PolicySwitch, projection('ptc'));
  assert.equal(a.render(), null);
  const d = mount(bundle.DisguiseSwitch, projection('ptc'));
  assert.equal(d.render(), null);
  assert.equal(fetchCalls.length, 0, 'no policy round trip for an unguarded session');
});

await test('intent tab: registered on the first pass from the projection, no fetch needed', async () => {
  reset();
  const registered = [];
  bundle.setTestHooks({
    activeSession: () => 's-guarded',
    clientCtx: {
      slots: {
        inject: (_name, cb) => cb(),
        register: (spec) => { registered.push(spec); return () => { registered.disposed = (registered.disposed ?? 0) + 1; }; },
      },
    },
  });
  const t0 = performance.now();
  const inst = mount(bundle.IntentTabGate, projection('cordis-unrestricted'));
  inst.render();
  const elapsed = performance.now() - t0;
  assert.equal(registered.length, 1, 'tab registered synchronously in the effect of the first commit');
  assert.equal(registered[0].id, bundle.INTENT_TAB_ID);
  assert.equal(registered[0].name, 'conversation.view');
  assert.ok(elapsed < 100, `registration took ${elapsed.toFixed(1)} ms (budget 100 ms)`);
  assert.equal(fetchCalls.filter((u) => u.startsWith('/refusal-reverse/policy')).length, 0, 'projection path does not wait for the policy route');
  assert.ok(fetchCalls.every((u) => u === '/message-edit/debug'), 'only the diagnostics report is posted');

  // Non-guarded session: no tab, no request.
  reset();
  const other = [];
  bundle.setTestHooks({ activeSession: () => 's-other', clientCtx: { slots: { inject: (_n, cb) => cb(), register: (spec) => { other.push(spec); return () => {}; } } } });
  const inst2 = mount(bundle.IntentTabGate, projection('ptc'));
  inst2.render();
  assert.equal(other.length, 0);
  assert.equal(fetchCalls.length, 0);
});

await test('without a projection the host-confirmed path still works, with a fast retry schedule', async () => {
  reset();
  assert.ok(bundle.ASK_POLICY_RETRY_DELAYS[0] <= 100, 'first retry within 100 ms');
  assert.ok(bundle.ASK_POLICY_RETRY_DELAYS.reduce((a, b) => a + b, 0) > 1000, 'still covers the hydration gap');
  const inst = mount(bundle.PolicySwitch, {});
  assert.equal(inst.render(), null, 'unknown projection: hidden until the host answers');
  assert.equal(fetchCalls.length, 1);
  await respondAll({ ok: true, active: true, onRefusal: 'ask' });
  inst.render();
  assert.ok(inst.tree !== null && inst.tree.type === bundle.PolicySwitchView, 'host-confirmed path shows the switch');
});

console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
