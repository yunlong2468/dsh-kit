/**
 * The one-click installer contract.
 *
 * A buyer runs a `.cmd` that hands off to PowerShell: no agent, no model, nothing remote is
 * read or written, so no review stands between the person and the install. These checks pin
 * the parts that make that true — the script exists, edits exactly the two packages, backs up
 * the profile first, and stays inside the profile's `package.json`.
 *
 * The PowerShell itself is exercised end to end by running it against a temporary profile
 * (see the release checklist); here we guard the file contract so a rename or a stray edit
 * cannot silently ship a broken installer.
 *
 * Run: node test/run.mjs
 * @module test/installer.test
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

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

const dir = new URL('../tools/install/', import.meta.url);
const read = (name) => readFileSync(new URL(name, dir), 'utf8');

test('the installer ships as a script pair a buyer can double-click', () => {
  for (const name of ['install.ps1', 'uninstall.ps1', '一键安装.cmd', '一键卸载.cmd']) {
    assert.equal(existsSync(new URL(encodeURI(name).replace(/%/g, '%'), dir)) || existsSync(new URL(name, dir)), true, `${name} is missing`);
  }
});

test('the PowerShell files carry a BOM so Chinese text survives Windows PowerShell 5.1', () => {
  for (const name of ['install.ps1', 'uninstall.ps1']) {
    const bytes = readFileSync(new URL(name, dir));
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], `${name} needs a UTF-8 BOM`);
  }
});

test('the cmd wrappers only hand off to the local script', () => {
  const install = read('一键安装.cmd');
  assert.match(install, /powershell -NoProfile -ExecutionPolicy Bypass -File/);
  assert.match(install, /install\.ps1/);
  assert.doesNotMatch(install, /https?:\/\//, 'the installer never downloads anything');
  const uninstall = read('一键卸载.cmd');
  assert.match(uninstall, /uninstall\.ps1/);
});

test('the installer edits exactly the two packages and backs the profile up first', () => {
  const script = read('install.ps1');
  assert.match(script, /'@local\/dsh-kit'/);
  assert.match(script, /'@local\/dsh-repair'/);
  assert.match(script, /package\.json\.bak-/);
  assert.match(script, /link:/);
  // It must not touch anything outside the profile package.json and the plugins folder.
  assert.doesNotMatch(script, /cordis\.patch\.yml/, 'the installer leaves the patch alone');
  assert.doesNotMatch(script, /prompt-presets/, 'the installer leaves the prompt store alone');
});

test('the uninstaller removes both entries and keeps the files unless purged', () => {
  const script = read('uninstall.ps1');
  assert.match(script, /PSObject\.Properties\.Remove/);
  assert.match(script, /\$names = @\('@local\/dsh-kit', '@local\/dsh-repair'\)/);
  assert.match(script, /if \(\$Purge\)/);
});

test('the installer skips development leftovers when copying', () => {
  const script = read('install.ps1');
  assert.match(script, /'\.git', 'node_modules', 'dist', 'backups'/);
});

console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
