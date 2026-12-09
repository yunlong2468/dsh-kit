#!/usr/bin/env node
/**
 * Print the intent-detection diagnostic as JSON.
 *
 * The tuning panel exports the same object; this exists so an agent — a shell tool, an MCP
 * server wrapping this command — can read it without a browser. Two sources, in order:
 *
 *   1. the live host, at `--url` (default `http://127.0.0.1:<DSH web port>/refusal-reverse/report`),
 *   2. the files the panel writes, when the host is not reachable.
 *
 * Exit codes: 0 on success, 1 when neither source could be read.
 *
 * Usage:
 *   node tools/intent-report.mjs --json
 *   node tools/intent-report.mjs --out reports/intent.json
 *   node tools/intent-report.mjs --url http://127.0.0.1:4180/refusal-reverse/report
 *   node tools/intent-report.mjs --session session-abc --json
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Parse `--flag value` pairs.
 * @param {readonly string[]} argv - process arguments after the script.
 * @returns {Record<string, string | boolean>} parsed flags.
 */
function parseArgs(argv) {
  /** @type {Record<string, string | boolean>} */
  const out = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      out[key] = true;
      continue;
    }
    out[key] = next;
    index += 1;
  }
  return out;
}

/**
 * Read the persisted values from the profile, as the panel's fallback source.
 * @returns {any} a report-shaped object.
 */
function fromFiles() {
  const home = process.env.DSH_PROFILE_DIR ?? join(homedir(), '.dsh');
  const settingsFile = join(home, 'refusal-reverse.json');
  let stored = {};
  try {
    stored = JSON.parse(readFileSync(settingsFile, 'utf8'));
  } catch {
    stored = {};
  }
  let version = '';
  try {
    version = String(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? '');
  } catch {
    version = '';
  }
  return {
    ok: true,
    schema: 'dsh-kit/intent-report@1',
    source: 'files',
    version,
    generatedAt: new Date().toISOString(),
    effective: stored,
    runtime: null,
    note: '宿主未连接：只有持久化值，没有实时执行证据。打开应用后可用 --url 读取实时数据。',
  };
}

/**
 * Ask the running host for the report.
 * @param {string} url - report URL.
 * @param {number} timeoutMs - abort after this long.
 * @returns {Promise<any>} the parsed body.
 */
async function fromHost(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (response.ok !== true) throw new Error(`HTTP ${String(response.status)}`);
    return { ...(await response.json()), source: 'host' };
  } finally {
    clearTimeout(timer);
  }
}

const args = parseArgs(process.argv.slice(2));
const session = typeof args.session === 'string' ? args.session : '';
const base = typeof args.url === 'string'
  ? args.url
  : `http://127.0.0.1:${process.env.DSH_WEB_PORT ?? '4180'}/refusal-reverse/report`;

let report;
try {
  report = await fromHost(session === '' ? base : `${base}?sessionId=${encodeURIComponent(session)}`, 1500);
} catch (error) {
  report = { ...fromFiles(), hostError: String(error?.message ?? error) };
}

const text = `${JSON.stringify(report, null, 2)}\n`;
if (typeof args.out === 'string' && args.out !== '') {
  mkdirSync(dirname(args.out), { recursive: true });
  writeFileSync(args.out, text, 'utf8');
  if (args.json !== true) console.log(`written ${args.out}`);
}
if (args.json === true || typeof args.out !== 'string') {
  process.stdout.write(text);
}
if (report.ok !== true) process.exitCode = 1;
