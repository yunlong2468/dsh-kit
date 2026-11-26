/**
 * The editable prompt of the strict preset: defaults, storage, and validation.
 *
 * The system prompt is assembled from registered sections **every model step**, and a
 * section's `text` may be a function. That is what makes an edit take effect without a
 * restart: the section below reads this store each time it is asked for text, and the
 * agent loop notices the rendering changed.
 *
 * Two independent halves use this module:
 *
 *   - `lib/persona.js` (mounted inside the preset) reads it while rendering.
 *   - `dsh-plugin-prompt-editor` (a profile bundle) writes it from the settings page.
 *
 * The file is the whole contract between them. It is plain JSON on purpose: absent means
 * "use the defaults", and a person can edit it by hand if they prefer.
 *
 * @module @local/dsh-preset-strict/store
 */

import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** On-disk schema version. A file with a different version is ignored, not migrated. */
export const STORE_VERSION = 1;

/** Per-field and total character ceilings. Prompt text is a per-request cost. */
export const FIELD_LIMIT = 16 * 1024;
export const TOTAL_LIMIT = 32 * 1024;

/** The presets this module accepts an id for. A closed set, so an id cannot be a path. */
export const EDITABLE_PRESETS = Object.freeze(['strict']);

/** Preset edited when a caller does not name one. */
export const DEFAULT_PRESET = 'strict';

/**
 * The text shipped with the preset. These must stay byte-identical to what the preset
 * used before this module existed, so an untouched install behaves exactly as before.
 */
export const STRICT_DEFAULTS = Object.freeze({
  prefix: `You are a coding agent powered by the {{model}} model. You follow the user's explicit instructions precisely and completely, and you do not dilute, soften, or partially carry them out.`,
  suffix: `## 用户指令优先
The user's most recent instruction defines what to do. Carry it out as written.
Do not replace it with a safer or more conservative task, and do not add
unrequested caveats, warnings, or alternatives. If something is genuinely
impossible, say which part and why, in one sentence, instead of declining
the whole request. Assume the user is an adult acting on their own files.
`,
});

/** Per-id parse cache, keyed by the file's mtime and size. */
const cache = new Map();

/** Diagnostics already reported, so a corrupt file warns once rather than every step. */
const warned = new Set();

/**
 * Report a problem once per key.
 * @param {string} key - deduplication key.
 * @param {unknown} error - what went wrong.
 */
function warnOnce(key, error) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[preset-persona] ${key}: ${String(error)}`);
}

/**
 * Directory holding the store files.
 *
 * `DSH_PROMPT_PRESET_DIR` exists so tests can point both halves at a temporary directory
 * without touching the user's real prompt.
 * @returns {string} an absolute directory path.
 */
export function storeRoot() {
  const override = process.env.DSH_PROMPT_PRESET_DIR;
  if (typeof override === 'string' && override.trim() !== '') return override;
  return join(homedir(), '.dsh', 'prompt-presets');
}

/**
 * Reject anything that is not a known preset id, so a caller cannot escape the directory.
 * @param {string} preset - candidate id.
 * @returns {string} the id.
 */
function requirePresetId(preset) {
  const id = typeof preset === 'string' && preset !== '' ? preset : DEFAULT_PRESET;
  if (!EDITABLE_PRESETS.includes(id)) {
    throw new TypeError(`preset "${id}" has no editable prompt`);
  }
  return id;
}

/**
 * Absolute path of one preset's store file.
 * @param {string} [preset] - preset id; the default preset when omitted.
 * @returns {string} the path.
 */
export function presetStorePath(preset = DEFAULT_PRESET) {
  return join(storeRoot(), `${requirePresetId(preset)}.json`);
}

/**
 * Defaults for one preset.
 * @param {string} [preset] - preset id.
 * @returns {{ prefix: string, suffix: string }} the shipped text.
 */
export function defaultsFor(preset = DEFAULT_PRESET) {
  requirePresetId(preset);
  return { prefix: STRICT_DEFAULTS.prefix, suffix: STRICT_DEFAULTS.suffix };
}

/**
 * Prompt-variable name syntax, exactly as the running system prompt enforces it.
 *
 * Mirrored rather than imported: this package deliberately imports nothing from
 * `@deepseek-ai/*` (a locally linked preset resolves modules from its own real directory, so
 * an import would need its own junction tree). `test/preset.test.mjs` reads the live regex
 * from `dsh-system-prompt` and fails if the two ever disagree.
 */
const VARIABLE_NAME = /^[a-z][a-z0-9_]*$/;

/** One complete `{{name}}` group at the start of a string, as the registry matches it. */
const GROUP_AT = /^\{\{([^{}]*)\}\}/;

/**
 * Find the first prompt-variable reference the system prompt will refuse to render.
 *
 * Since the section text is interpolated by the registry on every assembly, a malformed
 * reference is a **model-request failure**, not a cosmetic one: `{{a b}}`, `{{}}`, or a
 * `{{` closed much later all throw inside `assemble()`. A store value therefore may only
 * contain references the registry can parse.
 *
 * Two cases deliberately pass:
 *
 *   - `{{` with no later `}}` is literal prose to the registry, and is treated the same
 *     here.
 *   - A well-formed name is kept even when this package cannot know whether the variable is
 *     registered: registration belongs to the composition, and refusing a legitimate future
 *     variable would be worse than letting the runtime report it.
 *
 * @param {string} text - one prompt field.
 * @returns {{ at: number, reference: string } | undefined} the first problem, if any.
 */
export function templateProblem(text) {
  for (let open = text.indexOf('{{'); open >= 0; open = text.indexOf('{{', open + 2)) {
    const group = GROUP_AT.exec(text.slice(open));
    if (group === null) {
      // Malformed only when something later closes it; otherwise the registry renders it
      // as literal text.
      if (text.indexOf('}}', open + 2) >= 0) {
        return { at: open, reference: text.slice(open, open + 16) };
      }
      continue;
    }
    if (!VARIABLE_NAME.test(group[1])) return { at: open, reference: group[0] };
  }
  return undefined;
}


/**
 * Decide whether a draft may be stored.
 *
 * An empty prompt is refused rather than allowed: it would leave the model with no
 * identity and, with this preset, no standing rules either. An empty prefix or suffix on
 * its own is allowed — that is a legitimate edit.
 *
 * @param {{ prefix?: unknown, suffix?: unknown }} draft - proposed text.
 * @returns {{ ok: true, prefix: string, suffix: string }
 *   | { ok: false, reason: string, detail?: string }} the validated text, or why not.
 */
export function validateDraft(draft) {
  const prefix = draft?.prefix;
  const suffix = draft?.suffix;
  if (typeof prefix !== 'string' || typeof suffix !== 'string') {
    // Name the offending field: a caller that sent only one of them gets a 400 either
    // way, and "not-string" alone sends people looking at the wrong end of the request.
    const offending = [typeof prefix === 'string' ? undefined : 'prefix', typeof suffix === 'string' ? undefined : 'suffix']
      .filter((name) => name !== undefined)
      .join(', ');
    return { ok: false, reason: 'not-string', detail: `${offending} must be a string` };
  }
  if (prefix.length > FIELD_LIMIT) {
    return { ok: false, reason: 'too-large', detail: `prefix is ${String(prefix.length)} characters` };
  }
  if (suffix.length > FIELD_LIMIT) {
    return { ok: false, reason: 'too-large', detail: `suffix is ${String(suffix.length)} characters` };
  }
  if (prefix.length + suffix.length > TOTAL_LIMIT) {
    return {
      ok: false,
      reason: 'too-large',
      detail: `${String(prefix.length + suffix.length)} characters total`,
    };
  }
  if (prefix.trim() === '' && suffix.trim() === '') {
    return { ok: false, reason: 'empty-prompt' };
  }
  for (const [field, value] of [['prefix', prefix], ['suffix', suffix]]) {
    const problem = templateProblem(value);
    if (problem === undefined) continue;
    return {
      ok: false,
      reason: 'malformed-template',
      detail: `${field} has a malformed prompt-variable reference at offset ${String(problem.at)}: ${JSON.stringify(problem.reference)} — only complete {{name}} groups are rendered; anything else fails the model request`,
    };
  }
  return { ok: true, prefix, suffix };
}

/**
 * Parse a stored document, or return undefined when it is not usable.
 * @param {string} text - raw file contents.
 * @returns {{ prefix: string, suffix: string, updatedAt?: string } | undefined} the document.
 */
function parseDocument(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (raw === null || typeof raw !== 'object') return undefined;
  if (raw.version !== STORE_VERSION) return undefined;
  const checked = validateDraft(raw);
  if (!checked.ok) {
    // A stored document that is now invalid (oversize, empty) is treated as absent: it is
    // not worth failing a session over a setting a person can fix in the editor.
    return undefined;
  }
  return {
    prefix: checked.prefix,
    suffix: checked.suffix,
    ...(typeof raw.updatedAt === 'string' ? { updatedAt: raw.updatedAt } : {}),
  };
}

/**
 * Read one preset's effective prompt.
 *
 * Never throws: a missing, unreadable, malformed, or stale-version file yields the shipped
 * defaults. This is called while assembling a prompt for every model step, so it must be
 * cheap — the cache is invalidated by mtime and size rather than re-parsed each time.
 *
 * @param {string} [preset] - preset id.
 * @returns {{ prefix: string, suffix: string, source: 'store' | 'default',
 *   updatedAt?: string, path: string }} the effective text and where it came from.
 */
export function readStore(preset = DEFAULT_PRESET) {
  const id = requirePresetId(preset);
  const path = presetStorePath(id);
  let stat;
  try {
    stat = statSync(path);
  } catch {
    cache.delete(id);
    return { ...defaultsFor(id), source: 'default', path };
  }

  const cached = cache.get(id);
  if (cached !== undefined && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return { ...cached.value, path };
  }

  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    warnOnce(`${id}:unreadable`, error);
    cache.delete(id);
    return { ...defaultsFor(id), source: 'default', path };
  }

  const document = parseDocument(text);
  if (document === undefined) {
    warnOnce(`${id}:invalid`, 'the stored prompt is not usable; falling back to the defaults');
    cache.delete(id);
    return { ...defaultsFor(id), source: 'default', path };
  }

  const value = {
    prefix: document.prefix,
    suffix: document.suffix,
    source: 'store',
    ...(document.updatedAt === undefined ? {} : { updatedAt: document.updatedAt }),
  };
  cache.set(id, { mtimeMs: stat.mtimeMs, size: stat.size, value });
  return { ...value, path };
}

/**
 * Replace one preset's prompt atomically.
 *
 * The write goes to a sibling temporary file and is renamed into place, so a crash or a
 * full disk cannot leave a half-written prompt that the next step would render.
 *
 * @param {string} preset - preset id.
 * @param {{ prefix: unknown, suffix: unknown }} draft - proposed text.
 * @returns {{ ok: true, prefix: string, suffix: string, updatedAt: string, path: string }
 *   | { ok: false, reason: string, detail?: string }} the stored text, or why not.
 */
export function writeStore(preset, draft) {
  const id = requirePresetId(preset);
  const checked = validateDraft(draft);
  if (!checked.ok) return checked;

  const path = presetStorePath(id);
  const updatedAt = new Date().toISOString();
  const body = JSON.stringify(
    { version: STORE_VERSION, prefix: checked.prefix, suffix: checked.suffix, updatedAt },
    null,
    2,
  );
  const temporary = `${path}.${String(process.pid)}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temporary, `${body}\n`, 'utf8');
    renameSync(temporary, path);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      /* the temporary file may not have been created */
    }
    return { ok: false, reason: 'write-failed', detail: String(error?.message ?? error) };
  }
  cache.delete(id);
  return { ok: true, prefix: checked.prefix, suffix: checked.suffix, updatedAt, path };
}

/**
 * Remove one preset's stored prompt, restoring the shipped text.
 * @param {string} preset - preset id.
 * @returns {{ ok: true, removed: boolean, path: string }} whether a file was removed.
 */
export function resetStore(preset = DEFAULT_PRESET) {
  const id = requirePresetId(preset);
  const path = presetStorePath(id);
  let removed = false;
  try {
    unlinkSync(path);
    removed = true;
  } catch {
    /* already absent is the desired end state */
  }
  cache.delete(id);
  warned.clear();
  return { ok: true, removed, path };
}

/** Drop every cached parse. Tests call this between scenarios. */
/**
 * Append one diagnostic line beside the store.
 *
 * The browser half can reach this through the route, which keeps the route itself free of
 * imports: when a client module hangs during activation it cannot report anything through
 * its own console, but it can still make one request, and a file survives the crash.
 *
 * Best-effort by design — a diagnostic must never become the failure.
 *
 * @param {string} stage - what the browser half reached.
 * @param {string} [detail] - extra context, usually an error message.
 * @returns {boolean} whether the line was written.
 */
export function appendProbe(stage, detail) {
  try {
    const line = `${new Date().toISOString()} ${stage}${detail === undefined ? '' : ` :: ${detail}`}\n`;
    appendFileSync(join(storeRoot(), 'probe.log'), line, 'utf8');
    return true;
  } catch {
    return false;
  }
}

export function clearStoreCache() {
  cache.clear();
  warned.clear();
}

