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
  // The backup copies prompt-presets, but nothing in the installer writes into it.
  assert.doesNotMatch(script, /(Set-Content|WriteAllText)[^\n]*prompt-presets/i, 'the installer never writes into the prompt store');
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

test('the installer writes the profile without a BOM, and a fix script can repair one', () => {
  // A customer's host crashed on startup with:
  //   DesktopHostFatalError: Unexpected token '', "{ ... " is not valid JSON
  // because `Set-Content -Encoding UTF8` (Windows PowerShell 5.1) prepends a BOM, and DSH
  // parses that file with a reader that does not strip it.
  const install = read('install.ps1');
  assert.match(install, /\[System\.IO\.File\]::WriteAllText\(\$profilePkg/, 'written through the .NET writer');
  assert.match(install, /UTF8Encoding\(\$false\)/, 'that writer is told to emit no BOM');
  assert.doesNotMatch(install, /Set-Content[^\n]*-Encoding UTF8/, 'Set-Content would reintroduce the BOM');
  const uninstall = read('uninstall.ps1');
  assert.match(uninstall, /UTF8Encoding\(\$false\)/);
  assert.doesNotMatch(uninstall, /Set-Content[^\n]*-Encoding UTF8/);

  // The repair script a customer runs when the host no longer starts.
  const fix = read('fix-bom.ps1');
  assert.match(fix, /0xEF, 0xBB, 0xBF/);
  assert.match(fix, /ReadAllBytes/);
  assert.match(fix, /WriteAllBytes/);
  assert.match(fix, /bak-bom-/, 'it keeps a copy of what it changes');
  assert.match(read('修复配置BOM.cmd'), /fix-bom\.ps1/);
});

test('the installer snapshots the whole profile before it touches anything, and ships a restore script', () => {
  // Other plugins on the same profile can stop DSH from starting after our install. The
  // installer therefore snapshots the profile folder, the previous dsh-kit / dsh-repair and
  // the prompt store into .dsh/kit-backups/pre-install-<stamp>, and writes restore.ps1.
  const script = read('install.ps1');
  assert.match(script, /function Backup-BeforeInstall/, 'backup function exists');
  const callAt = script.indexOf('$backupRoot = Backup-BeforeInstall');
  const copyAt = script.indexOf("Copy-Plugin (Join-Path $source 'dsh-kit')");
  assert.ok(callAt > 0, 'backup is called');
  assert.ok(copyAt > 0 && callAt < copyAt, 'backup runs before the first plugin copy');
  assert.match(script, /kit-backups\\pre-install-/, 'backs up into .dsh/kit-backups/pre-install-*');
  assert.match(script, /restore\.ps1/, 'writes a restore script');
  assert.match(script, /robocopy \$profileDir \$profileBackup/, 'snapshots the profile folder');
  assert.match(script, /prompt-presets/, 'snapshots the prompt store');
});

console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
