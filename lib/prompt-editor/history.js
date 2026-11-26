/**
 * Save-points for the editable prompt, so a bad edit can be undone from the page.
 *
 * The store keeps exactly one file: a save overwrites it atomically and the previous text
 * is gone. The panel's only recovery path was 「恢复默认」, which throws away the person's
 * own text — the opposite of what someone wants after a mis-paste. This module keeps a
 * bounded ring of snapshots beside the store (`history/` next to `strict.json`), so the
 * recovery path is "go back to what I had", not "go back to the factory".
 *
 * Design constraints, all learned from the store's own contract:
 *
 *   - **Same directory root.** `DSH_PROMPT_PRESET_DIR` (or `~/.dsh/prompt-presets`) is the
 *     one knob both halves already honour; history lives in its `history/` subdirectory so a
 *     test or another machine can relocate everything with that single variable.
 *   - **Never throw.** Snapshotting happens inside a save; a full disk or a locked file must
 *     cost the snapshot, not the save. Every entry point returns a result object.
 *   - **Bounded.** {@link KEEP} files per preset, oldest pruned on write. A prompt is a few
 *     KiB, so the ring costs well under 200 KiB.
 *   - **Name is the index.** Files are `<yyyyMMdd-HHmmss>[-reason].json`; the name sorts
 *     chronologically without reading anything, and {@link NAME_PATTERN} is also the
 *     traversal guard (a caller may only name something this module could have created).
 *
 * @module dsh-plugin-prompt-editor/history
 */

import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** How many snapshots to keep per preset. */
export const KEEP = 30;

/** The only file names this module reads back: its own format, and nothing else. */
export const NAME_PATTERN = /^\d{8}-\d{6}(?:-[a-z][a-z-]*)?\.json$/;

/** Reasons a snapshot can carry; part of the file name. */
const REASONS = new Set(['save', 'reset', 'restore', 'before']);

/**
 * Directory holding the prompt store files.
 * @returns {string} absolute directory.
 */
function storeRoot() {
  const override = process.env.DSH_PROMPT_PRESET_DIR;
  if (typeof override === 'string' && override.trim() !== '') return override;
  return join(homedir(), '.dsh', 'prompt-presets');
}

/**
 * Directory holding the snapshots.
 * @returns {string} absolute directory.
 */
export function historyRoot() {
  return join(storeRoot(), 'history');
}

/**
 * Format a date as the sortable stamp used in file names.
 * @param {Date} date - moment to encode (local time, like the name a person reads).
 * @returns {string} `yyyyMMdd-HHmmss`.
 */
function stamp(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${String(date.getFullYear())}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
    + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/**
 * Render a name back into something readable in the panel.
 * @param {string} name - stored file name.
 * @returns {string} `2026-11-25 22:37:36 · save`.
 */
function describeName(name) {
  const match = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(?:-([a-z-]+))?\.json$/.exec(name);
  if (match === null) return name;
  const [, y, mo, d, h, mi, s, reason] = match;
  return `${y}-${mo}-${d} ${h}:${mi}:${s}${reason === undefined ? '' : ` · ${reason}`}`;
}

/**
 * Absolute path of one snapshot.
 * @param {string} preset - preset id.
 * @param {string} name - file name.
 * @returns {string} absolute path.
 */
function pathOf(preset, name) {
  return join(historyRoot(), `${preset}__${name}`);
}

/**
 * Every snapshot file name of one preset, newest first.
 * @param {string} preset - preset id.
 * @returns {string[]} names.
 */
function namesOf(preset) {
  try {
    const prefix = `${preset}__`;
    return readdirSync(historyRoot())
      .filter((entry) => entry.startsWith(prefix) && NAME_PATTERN.test(entry.slice(prefix.length)))
      .map((entry) => entry.slice(prefix.length))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

/**
 * Read one snapshot, or undefined when it is missing or unreadable.
 * @param {string} preset - preset id.
 * @param {string} name - file name from {@link list}.
 * @returns {{ prefix: string, suffix: string, at?: string } | undefined} the stored text.
 */
export function read(preset, name) {
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(pathOf(preset, name), 'utf8'));
    if (typeof parsed?.prefix !== 'string' || typeof parsed?.suffix !== 'string') return undefined;
    return {
      prefix: parsed.prefix,
      suffix: parsed.suffix,
      ...(typeof parsed.at === 'string' ? { at: parsed.at } : {}),
    };
  } catch {
    return undefined;
  }
}

/**
 * List the snapshots of one preset, newest first.
 *
 * Each entry carries its own character counts so the panel can show a size without a second
 * request; a corrupt file is skipped rather than reported, because the list is a menu.
 *
 * @param {string} preset - preset id.
 * @returns {{ name: string, label: string, at?: string, prefixChars: number, suffixChars: number }[]} entries.
 */
export function list(preset) {
  const entries = [];
  for (const name of namesOf(preset)) {
    const value = read(preset, name);
    if (value === undefined) continue;
    entries.push({
      name,
      label: describeName(name),
      ...(value.at === undefined ? {} : { at: value.at }),
      prefixChars: value.prefix.length,
      suffixChars: value.suffix.length,
    });
  }
  return entries;
}

/**
 * Delete everything past {@link KEEP}.
 * @param {string} preset - preset id.
 * @returns {void}
 */
function prune(preset) {
  const names = namesOf(preset);
  for (const name of names.slice(KEEP)) {
    try {
      unlinkSync(pathOf(preset, name));
    } catch {
      /* a file that cannot be removed is not worth failing a save over */
    }
  }
}

/**
 * Store one snapshot, skipping an exact repeat of the newest one.
 *
 * The skip matters: a save that changes nothing, or a save-then-immediately-reset cycle,
 * must not bury the interesting version under identical copies.
 *
 * @param {string} preset - preset id.
 * @param {{ prefix: string, suffix: string }} value - the text to keep.
 * @param {'save' | 'reset' | 'restore' | 'before'} [reason] - why it was taken.
 * @returns {{ ok: true, name?: string, skipped?: true } | { ok: false, reason: string, detail?: string }}
 *   what happened.
 */
export function snapshot(preset, value, reason = 'save') {
  try {
    const prefix = typeof value?.prefix === 'string' ? value.prefix : '';
    const suffix = typeof value?.suffix === 'string' ? value.suffix : '';
    if (prefix === '' && suffix === '') return { ok: true, skipped: true };

    const newest = namesOf(preset)[0];
    if (newest !== undefined) {
      const previous = read(preset, newest);
      if (previous !== undefined && previous.prefix === prefix && previous.suffix === suffix) {
        return { ok: true, skipped: true, name: newest };
      }
    }

    const tag = REASONS.has(reason) ? reason : 'save';
    const name = `${stamp(new Date())}${tag === 'save' ? '' : `-${tag}`}.json`;
    const path = pathOf(preset, name);
    const directory = historyRoot();
    mkdirSync(directory, { recursive: true });
    const body = JSON.stringify(
      { version: 1, preset, prefix, suffix, at: new Date().toISOString(), reason: tag },
      null,
      2,
    );
    const temporary = `${path}.${String(process.pid)}.tmp`;
    writeFileSync(temporary, `${body}\n`, 'utf8');
    renameSync(temporary, path);
    prune(preset);
    return { ok: true, name };
  } catch (error) {
    return { ok: false, reason: 'history-write-failed', detail: String(error?.message ?? error) };
  }
}
