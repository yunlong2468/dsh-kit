/**
 * Raw Computer-Use tool goes to our three presets and the official `ptc` preset only.
 *
 * Host `dsh-cua` accepts ONE `agentPreset` id for the raw tool (default `ptc`), and gives
 * every other preset the program form. The kit therefore switches the host to its documented
 * global mode (`agentPreset: false`, raw tool for everyone) and this plugin takes it back
 * with `tools.restrict({ deny: ['cua'] })` for every agent whose composed preset is not on
 * the allow-list. These checks pin the allow-list, the create/switch sync and the patch rows.
 *
 * Run: node test/run.mjs
 * @module test/cua-presets.test
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  allows,
  apply,
  createCuaPresetGate,
  DEFAULTS,
  normalizeConfig,
  presetOfAgent,
} from '../lib/cua-presets/index.js';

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

/** One fake agent with a recording `tools.restrict`. */
function fakeAgent(preset) {
  const calls = [];
  const agent = {
    id: `agent-${preset ?? 'none'}`,
    session: { id: `session-${preset ?? 'none'}`, header: preset === undefined ? {} : { agentPreset: preset } },
    ctx: {
      tools: {
        restrict: (filter) => {
          const entry = { filter, disposed: false };
          calls.push(entry);
          return () => { entry.disposed = true; };
        },
      },
    },
  };
  return { agent, calls };
}

/** A context that records event handlers and exposes a fixed agent list. */
function fakeCtx(agents, composedPreset) {
  const handlers = new Map();
  const services = {
    agentPresets: composedPreset === undefined ? undefined : { composedPreset },
    agents: { list: () => agents },
  };
  return {
    handlers,
    ctx: {
      get: (name) => services[name],
      on: (event, handler) => { handlers.set(event, handler); return () => {}; },
      effect: (factory) => { const dispose = factory(); return typeof dispose === 'function' ? dispose : () => {}; },
    },
  };
}

test('the allow-list is our three presets plus the official ptc', () => {
  const cfg = normalizeConfig({});
  assert.deepEqual(cfg.presets, ['strict', 'ptc-unrestricted', 'cordis-unrestricted', 'ptc']);
  assert.deepEqual(DEFAULTS.presets, cfg.presets);
  assert.equal(cfg.tool, 'cua');
  for (const preset of cfg.presets) assert.equal(allows(cfg, preset), true, preset);
  for (const preset of ['standard', 'minimal', 'ptc-unrestricted2', '', undefined, null]) {
    assert.equal(allows(cfg, preset), false, String(preset));
  }
});

test('a config with an empty list denies every preset rather than allowing all', () => {
  const cfg = normalizeConfig({ presets: [] });
  assert.equal(allows(cfg, 'strict'), false);
  assert.equal(allows(cfg, 'ptc'), false);
});

test('allowed presets are never restricted; other presets lose cua', () => {
  const presets = new Map();
  const strict = fakeAgent('strict');
  const ptc = fakeAgent('ptc');
  const standard = fakeAgent('standard');
  presets.set(strict.agent.ctx, 'strict');
  presets.set(ptc.agent.ctx, 'ptc');
  presets.set(standard.agent.ctx, 'standard');
  const { ctx } = fakeCtx([], (scope) => presets.get(scope));
  const gate = createCuaPresetGate(ctx, normalizeConfig({}));
  gate.sync(strict.agent);
  gate.sync(ptc.agent);
  gate.sync(standard.agent);
  assert.equal(strict.calls.length, 0);
  assert.equal(ptc.calls.length, 0);
  assert.equal(standard.calls.length, 1);
  assert.deepEqual(standard.calls[0].filter, { deny: ['cua'] });
});

test('an agent with no resolvable preset is denied (fail closed)', () => {
  const unknown = fakeAgent(undefined);
  const { ctx } = fakeCtx([], () => undefined);
  const gate = createCuaPresetGate(ctx, normalizeConfig({}));
  gate.sync(unknown.agent);
  assert.equal(unknown.calls.length, 1);
});

test('the session header answers when composedPreset is unavailable', () => {
  const strict = fakeAgent('strict');
  const { ctx } = fakeCtx([]);
  assert.equal(presetOfAgent(ctx, strict.agent), 'strict');
});

test('switching a preset adds and lifts the mask; sync is idempotent', () => {
  let preset = 'cordis-unrestricted';
  const target = fakeAgent('cordis-unrestricted');
  const { ctx } = fakeCtx([target.agent], () => preset);
  const gate = createCuaPresetGate(ctx, normalizeConfig({}));
  gate.sync(target.agent);
  gate.sync(target.agent);
  assert.equal(target.calls.length, 0, 'allowed preset untouched (and no duplicate work)');
  preset = 'standard';
  target.agent.session.header.agentPreset = 'standard';
  gate.sync(target.agent);
  gate.sync(target.agent);
  assert.equal(target.calls.length, 1, 'denied once');
  assert.equal(target.calls[0].disposed, false);
  preset = 'ptc-unrestricted';
  target.agent.session.header.agentPreset = 'ptc-unrestricted';
  gate.sync(target.agent);
  assert.equal(target.calls[0].disposed, true, 'restriction lifted when the preset is allowed again');
});

test('apply syncs live agents and follows agent/created', () => {
  const existing = fakeAgent('standard');
  const fresh = fakeAgent('strict');
  const composed = new Map([[existing.agent.ctx, 'standard']]);
  const agents = [existing.agent];
  const { ctx, handlers } = fakeCtx(agents, (scope) => composed.get(scope));
  apply(ctx, {});
  assert.equal(existing.calls.length, 1, 'existing agent masked at mount');
  composed.set(fresh.agent.ctx, 'strict');
  const created = handlers.get('agent/created');
  assert.equal(typeof created, 'function', 'agent/created handler registered');
  created({ agent: fresh.agent });
  assert.equal(fresh.calls.length, 0, 'new allowed agent keeps cua');
  const late = fakeAgent('minimal');
  composed.set(late.agent.ctx, 'minimal');
  created({ agent: late.agent });
  assert.equal(late.calls.length, 1);
});

test('unloading the plugin lifts every mask it installed', () => {
  const denied = fakeAgent('standard');
  const { ctx } = fakeCtx([denied.agent], () => 'standard');
  let disposer;
  ctx.effect = (factory) => { const dispose = factory(); disposer = dispose; return dispose; };
  apply(ctx, {});
  assert.equal(denied.calls.length, 1);
  assert.equal(typeof disposer, 'function');
  disposer();
  assert.equal(denied.calls[0].disposed, true);
});

test('the kit patch ships the allow-list row and the global-cua overrides', () => {
  const text = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  assert.match(text, /id: cua-presets\s*\n\s*name: '@local\/dsh-kit\/cua-presets'/, 'plugin row is mounted');
  for (const preset of ['strict', 'ptc-unrestricted', 'cordis-unrestricted', 'ptc']) {
    const row = text.slice(text.indexOf('id: cua-presets'), text.indexOf('id: cua-presets') + 400);
    assert.ok(row.includes(`- ${preset}`), `allow-list mentions ${preset}`);
  }
  for (const rowId of ['cua-windows', 'cua-macos']) {
    const at = text.indexOf(`- id: ${rowId}`);
    assert.ok(at > 0, `${rowId} override row exists`);
    const block = text.slice(at, at + 160);
    assert.match(block, /agentPreset: false/, `${rowId} switches to global raw registration`);
  }
});

test('the plugin ships a Chinese locale dictionary and an icon like its siblings', () => {
  const zh = JSON.parse(readFileSync(new URL('../cua-presets/locale/zh.json', import.meta.url), 'utf8'));
  assert.equal(typeof zh.meta?.title, 'string');
  assert.ok(/[\u4e00-\u9fa5]/.test(zh.meta.title), 'Chinese title');
  assert.ok(/[\u4e00-\u9fa5]/.test(zh.meta.description ?? ''), 'Chinese description');
  const en = JSON.parse(readFileSync(new URL('../cua-presets/locale/en.json', import.meta.url), 'utf8'));
  assert.ok(en.meta?.title && en.meta?.description, 'English dictionary complete');
  const svg = readFileSync(new URL('../cua-presets/icon.svg', import.meta.url), 'utf8');
  assert.match(svg, /^<svg[\s\S]*viewBox="0 0 64 64"/, '64px icon');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.exports['./cua-presets/locale/*.json'], './cua-presets/locale/*.json');
  assert.equal(pkg.exports['./cua-presets/icon'], './cua-presets/icon.svg');
  const displayed = readFileSync(new URL('../lib/cua-presets/index.js', import.meta.url), 'utf8');
  assert.match(displayed, /export const displayName = '[^']*[\u4e00-\u9fa5][^']*'/);
});

test('the export table resolves the plugin path', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.exports['./cua-presets'], './lib/cua-presets/index.js');
});

console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
