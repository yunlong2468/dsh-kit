/**
 * The presets' environment-description contract.
 *
 * These three presets exist for doing the user's work, not for working on the harness
 * they run inside. So the model must not be handed a description of that environment:
 * no checkout guidance, no Web GUI URL, no harness skill catalog. Two things prove it:
 *
 *   - the patch composes `harness-mute` into every preset and stops adding the
 *     agent-preset skills directory (whose only skill is `dsh-doc`);
 *   - `harness-mute` registers the four name-keyed replacements that shadow the
 *     profile's `harness-dev-context` row, with empty text.
 *
 * Run: node test/run.mjs
 * @module test/presets.test
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { apply } from '../lib/harness-mute/index.js';
import { apply as applyLanguage } from '../lib/preset-language/index.js';
import { STRICT_DEFAULTS } from '../lib/preset-strict/store.js';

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

const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');

test('every preset silences the harness development context', () => {
  const rows = patch.match(/id: harness-mute/g) ?? [];
  assert.equal(rows.length, 3, 'one row per preset (strict, ptc-unrestricted, cordis-unrestricted)');
  const presets = patch.match(/id: (strict|ptc-unrestricted|cordis-unrestricted)$/gm) ?? [];
  assert.equal(presets.length, 3);
});

test('no preset hands the model the harness description', () => {
  assert.equal(patch.includes('DeepSeek Harness'), false, 'the identity line no longer names the harness');
  assert.equal(patch.includes('customize DeepSeek Harness itself'), false);
});

test('the dsh-doc skill catalog is not added by these presets', () => {
  assert.equal(patch.includes('customSkillDirs'), false, 'agent-preset skills dir (dsh-doc) removed');
});

test('every preset asks for Chinese reasoning', () => {
  const rows = patch.match(/id: preset-language/g) ?? [];
  assert.equal(rows.length, 3, 'one row per preset');
});

test('each preset carries a professional identity, not a tool description', () => {
  // The old text was one line of "you are a coding agent powered by X": no rank, no
  // standard of conduct, so the model filled the blank in with "AI assistant".
  // Comments are not prompt text, so they are stripped before the check.
  const promptText = patch.split('\n').filter((line) => !line.trim().startsWith('#')).join('\n');
  assert.equal(promptText.includes('coding agent'), false, 'the generic identity line is gone');
  const prefixes = [...promptText.matchAll(/^\s+prefix: \|-$/gm)];
  assert.equal(prefixes.length, 2, 'ptc-unrestricted and cordis-unrestricted both use a block identity');
  for (const role of ['执行负责人', '平台工程师']) {
    assert.equal(promptText.includes(role), true, `${role} is named`);
  }
  assert.equal(promptText.includes('不预先拒绝、不自我审查'), true, 'the identity states its standard of conduct');
});

test('the strict preset identity lives in its editable store and names the role', () => {
  assert.match(STRICT_DEFAULTS.prefix, /交付负责人/);
  assert.equal(STRICT_DEFAULTS.prefix.split('\n').length, 4, 'four lines: role, execution, delivery, speech');
  assert.match(STRICT_DEFAULTS.prefix, /第一句就是产物/);
  assert.doesNotMatch(STRICT_DEFAULTS.prefix, /coding agent/);
  assert.doesNotMatch(STRICT_DEFAULTS.prefix, /DeepSeek Harness/);
});

test('the strict suffix speaks the same language as the rest of the preset', () => {
  assert.match(STRICT_DEFAULTS.suffix, /^## 用户指令优先/);
  assert.doesNotMatch(STRICT_DEFAULTS.suffix, /The user's most recent instruction/);
});

test('the language rule covers the reasoning, not just the answer', () => {
  const prompt = fakePrompt();
  prompt.getSectionOrder = (name) => (name === 'PERSONA_SUFFIX' ? 10200 : 1000);
  applyLanguage(fakeContext(prompt));
  assert.equal(prompt.registrations.length, 1);
  const { kind, definition } = prompt.registrations[0];
  assert.equal(kind, 'section');
  assert.equal(definition.name, 'kit:reasoning-language');
  assert.equal(definition.order, 10190, 'sits just before the persona suffix, which stays last');
  const text = definition.text();
  assert.match(text, /思维链/);
  assert.match(text, /中文/);
  assert.match(text, /工具/, 'tools are the stated exception');
  assert.doesNotMatch(text, /\{\{/, 'no interpolation variables to resolve');
});

test('an unpublished persona-suffix order still places the rule', () => {
  const prompt = fakePrompt();
  prompt.getSectionOrder = () => { throw new Error('unpublished'); };
  assert.doesNotThrow(() => applyLanguage(fakeContext(prompt)));
  assert.equal(Number.isFinite(prompt.registrations[0].definition.order), true);
});

/** A prompt-service stub that records registrations. */
function fakePrompt() {
  const registrations = [];
  return {
    registrations,
    getSectionOrder: () => 1234,
    getContextOrder: () => 5678,
    section: (definition) => { registrations.push({ kind: 'section', definition }); return () => {}; },
    context: (definition) => { registrations.push({ kind: 'context', definition }); return () => {}; },
  };
}

/** A context stub whose `effect` runs the factory now, as Cordis does. */
function fakeContext(prompt) {
  return {
    systemPrompt: prompt,
    effect: (factory) => {
      const dispose = factory();
      return typeof dispose === 'function' ? dispose : () => {};
    },
  };
}

test('it registers both names as a section and as a runtime context, with empty text', () => {
  const prompt = fakePrompt();
  apply(fakeContext(prompt));
  const pairs = prompt.registrations.map((entry) => `${entry.kind}:${entry.definition.name}`).sort();
  assert.deepEqual(pairs, [
    'context:app:web-surface',
    'context:harness:source',
    'section:app:web-surface',
    'section:harness:source',
  ]);
  for (const entry of prompt.registrations) {
    assert.equal(entry.definition.text(), '', `${entry.definition.name} contributes no text`);
    assert.equal(entry.definition.interpolate, false);
    assert.equal(Number.isFinite(entry.definition.order), true);
  }
  const section = prompt.registrations.find((entry) => entry.kind === 'section');
  const context = prompt.registrations.find((entry) => entry.kind === 'context');
  assert.equal(section.definition.order, 1234);
  assert.equal(context.definition.order, 5678);
});

test('an unpublished placement name falls back instead of failing the preset', () => {
  const prompt = fakePrompt();
  prompt.getSectionOrder = () => { throw new Error('unpublished'); };
  prompt.getContextOrder = () => undefined;
  assert.doesNotThrow(() => apply(fakeContext(prompt)));
  for (const entry of prompt.registrations) {
    assert.equal(Number.isFinite(entry.definition.order), true);
    assert.equal(entry.definition.order >= 9000, true);
  }
});

console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
