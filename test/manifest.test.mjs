/**
 * Manifest integrity: every JSON file this package ships must be parseable the way
 * DSH reads it.
 *
 * A commit once bumped the version with PowerShell's `Set-Content -Encoding UTF8`,
 * which on that host wrote a UTF-8 **BOM** in front of the first `{`. `JSON.parse`
 * throws on a leading U+FEFF, and DSH reads every manifest as
 * `JSON.parse(readFileSync(path, 'utf8'))` — no BOM stripping:
 *
 *   - `dsh-client-modules` resolveMeta: the package's client bundle drops out of
 *     the boot graph,
 *   - `dsh-plugin-manager` bundle listing / path inspect: the Plugins page and
 *     `plugin_manager` fail for that bundle,
 *   - `dsh-plugin-package-inventory-deepseek` identityFromManifest.
 *
 * `require()` strips the BOM, so a check written that way passes and hides the
 * defect. This test reads bytes instead.
 *
 * Run: node test/run.mjs
 * @module test/manifest.test
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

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

const root = new URL('../', import.meta.url);

/**
 * Every JSON file this package ships: the manifest and the locale dictionaries.
 * @returns {URL[]} file URLs.
 */
function shippedJson() {
  const files = [new URL('package.json', root)];
  for (const directory of ['locale', 'message-edit/locale', 'prompt-editor/locale', 'refusal-reverse/locale', 'workspace-archive/locale', 'disguise/locale', 'cua-presets/locale', 'language-nudge/locale']) {
    let names;
    try {
      names = readdirSync(fileURLToPath(new URL(directory, root)));
    } catch {
      continue;
    }
    for (const name of names) if (name.endsWith('.json')) files.push(new URL(`${directory}/${name}`, root));
  }
  return files;
}

for (const file of shippedJson()) {
  const label = fileURLToPath(file).slice(fileURLToPath(root).length);
  test(`${label} has no byte-order mark`, () => {
    const bytes = readFileSync(file);
    assert.notDeepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'UTF-8 BOM before the first byte');
    assert.notDeepEqual([...bytes.subarray(0, 2)], [0xff, 0xfe], 'UTF-16LE BOM');
    assert.notDeepEqual([...bytes.subarray(0, 2)], [0xfe, 0xff], 'UTF-16BE BOM');
    assert.equal(bytes[0], 0x7b, 'first byte must be "{"');
  });

  test(`${label} parses with DSH's reader`, () => {
    // The exact call DSH makes; `require()` would strip a BOM and hide the defect.
    const value = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(typeof value, 'object');
    assert.notEqual(value, null);
  });
}

test('the manifest keeps its identity and version', () => {
  const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
  assert.equal(manifest.name, '@local/dsh-kit');
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(typeof manifest.dsh?.bundle?.patch, 'string');
  assert.equal(manifest.dsh?.client?.platform, 'web');
});

test('every preset row a patch mounts has an export to resolve', () => {
  // A row whose name is not exported loads as "not running" and silently does nothing,
  // which is exactly how the disguise plugin first shipped. Keep the two in step.
  const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
  const patch = readFileSync(new URL('cordis.patch.yml', root), 'utf8');
  const names = [...patch.matchAll(/name:\s*'(@local\/dsh-kit\/[^']+)'/g)].map((match) => match[1]);
  assert.ok(names.length > 0, 'the patch mounts something');
  const keys = Object.keys(manifest.exports);
  const missing = [];
  for (const full of new Set(names)) {
    const subpath = './' + full.replace('@local/dsh-kit/', '');
    const covered = keys.some((key) => key === subpath || (key.endsWith('/*') && subpath.startsWith(key.slice(0, -1))));
    if (!covered) missing.push(subpath);
  }
  assert.deepEqual(missing, [], 'every mounted name has an exports entry');
});

console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
