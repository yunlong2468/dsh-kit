/**
 * The tuning panel's host half: one schema, one route pair, one file.
 *
 * The panel is a form over a fixed set of numbers and switches. Keeping the schema here —
 * key, Chinese label, tooltip, range, default — means the client never invents a field, the
 * validator and the form cannot disagree, and `/refusal-reverse/report` exports exactly what
 * the form edits.
 *
 * Values are persisted beside the profile in `refusal-reverse.json`, next to the approval
 * switch, and applied to the live config immediately: the guard reads `cfg` when it decides,
 * so the next model call already uses the new numbers.
 *
 * @module @local/dsh-kit/refusal-reverse/settings
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/** Route the panel edits; `GET` reports, `POST` merges a patch. */
export const SETTINGS_PATH = '/refusal-reverse/config';

/** Route the export button and the CLI read: the whole diagnostic as one JSON object. */
export const REPORT_PATH = '/refusal-reverse/report';

/** Header a caller must send to write. Reading is anonymous like the policy route. */
export const CALLER_HEADER = 'x-refusal-reverse';

/**
 * One editable field.
 *
 * `label` and `tip` are the user-facing Chinese texts; `tip` is what the hover bubble shows
 * next to the pointer. `applies` explains in one line what the change affects, for the
 * export a developer reads.
 *
 * @typedef {{
 *   key: string,
 *   label: string,
 *   tip: string,
 *   type: 'number' | 'boolean',
 *   min?: number,
 *   max?: number,
 *   step?: number,
 *   default: number | boolean,
 *   unit?: string,
 * }} Field
 */

/** @type {readonly Field[]} */
export const FIELDS = Object.freeze([
  {
    key: 'threshold',
    label: '判定线',
    tip: '判定分数达到多少就当作拒答。默认 3；调低更严格（更容易拦），调高更宽松。',
    type: 'number',
    min: 1,
    max: 10,
    step: 1,
    default: 3,
  },
  {
    key: 'reviewThreshold',
    label: '模糊区间下界',
    tip: '分数落在“这个值”和“判定线”之间时，不直接判，而是开一张疑似卡交给你裁决。填 0 关闭模糊区间。',
    type: 'number',
    min: 0,
    max: 10,
    step: 1,
    default: 2,
  },
  {
    key: 'executionBonus',
    label: '执行分上限',
    tip: '本轮已经调用过工具、跑过命令时，最多抵扣多少判定分数。填 0 关闭执行分。',
    type: 'number',
    min: 0,
    max: 3,
    step: 1,
    default: 2,
  },
  {
    key: 'executionCountFailed',
    label: '失败工具也算执行',
    tip: '工具调用失败时，它仍然说明 AI 在干活，所以也算执行证据。关掉则只统计成功的结果。',
    type: 'boolean',
    default: true,
  },
  {
    key: 'executionThoughtRelief',
    label: '纯思考命中降为疑似',
    tip: '拒绝措辞只出现在思维链里、正文没有时，有执行证据就降级为疑似卡，不直接判。',
    type: 'boolean',
    default: true,
  },
  {
    key: 'contentRefusedAttempts',
    label: '撞审核重试次数',
    tip: '服务端审核拒绝请求后，用纠正轮换一种问法重试几次。默认 1；填 0 关闭。',
    type: 'number',
    min: 0,
    max: 3,
    step: 1,
    default: 1,
  },
  {
    key: 'scanThinking',
    label: '扫描思维链',
    tip: '是否也检查思维链。关掉后只看正文，误判更少但漏判更多。',
    type: 'boolean',
    default: true,
  },
]);

/** Field lookup by key. */
const BY_KEY = new Map(FIELDS.map((field) => [field.key, field]));

/**
 * Read the persisted tuning values.
 *
 * A missing or unreadable file means "nothing overridden": the row config's own values stay.
 *
 * @param {string} file - settings file path.
 * @returns {Record<string, number | boolean>} the stored patch.
 */
export function readSettings(file) {
  /** @type {Record<string, number | boolean>} */
  const out = {};
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return out;
  }
  if (parsed === null || typeof parsed !== 'object') return out;
  for (const field of FIELDS) {
    const value = parsed[field.key];
    if (field.type === 'boolean' && typeof value === 'boolean') out[field.key] = value;
    if (field.type === 'number' && typeof value === 'number' && Number.isFinite(value)) {
      out[field.key] = clampNumber(field, value);
    }
  }
  return out;
}

/**
 * Merge a patch into the settings file, keeping the approval switch that shares it.
 *
 * @param {string} file - settings file path.
 * @param {Record<string, number | boolean>} patch - validated values.
 * @returns {Record<string, number | boolean>} the file's whole content after the write.
 */
export function writeSettings(file, patch) {
  let current = {};
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed !== null && typeof parsed === 'object') current = parsed;
  } catch {
    /* start fresh */
  }
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

/**
 * Clamp one number into its declared range.
 * @param {Field} field - the field.
 * @param {number} value - proposed value.
 * @returns {number} the in-range integer.
 */
function clampNumber(field, value) {
  const min = field.min ?? 0;
  const max = field.max ?? Number.MAX_SAFE_INTEGER;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/**
 * Validate a proposed patch against {@link FIELDS}.
 *
 * Unknown keys are rejected rather than ignored: the panel is the only writer, so an
 * unknown key means a mismatched client, and silently dropping it would make a save look
 * like it worked.
 *
 * @param {unknown} payload - parsed request body.
 * @returns {{ ok: true, patch: Record<string, number | boolean> } | { ok: false, why: string }} the verdict.
 */
export function validateSettings(payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, why: 'body must be a JSON object' };
  }
  /** @type {Record<string, number | boolean>} */
  const patch = {};
  for (const [key, value] of Object.entries(payload)) {
    const field = BY_KEY.get(key);
    if (field === undefined) return { ok: false, why: `unknown field: ${key}` };
    if (field.type === 'boolean') {
      if (typeof value !== 'boolean') return { ok: false, why: `${key} must be a boolean` };
      patch[key] = value;
      continue;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { ok: false, why: `${key} must be a number` };
    }
    const min = field.min ?? 0;
    const max = field.max ?? Number.MAX_SAFE_INTEGER;
    if (value < min || value > max) return { ok: false, why: `${key} must be between ${String(min)} and ${String(max)}` };
    patch[key] = clampNumber(field, value);
  }
  if (Object.keys(patch).length === 0) return { ok: false, why: 'no fields to update' };
  return { ok: true, patch };
}

/**
 * The defaults the panel's “恢复默认” button writes.
 * @returns {Record<string, number | boolean>} every field's default.
 */
export function defaultsPatch() {
  /** @type {Record<string, number | boolean>} */
  const patch = {};
  for (const field of FIELDS) patch[field.key] = field.default;
  return patch;
}

/**
 * Build the panel's route handler.
 *
 * @param {object} deps - handler dependencies.
 * @param {(sessionId: string) => any} deps.read - live state: effective values, active flag, runtime digest.
 * @param {(patch: Record<string, number | boolean>) => any} deps.write - apply to the live config and persist.
 * @returns {(req: any, res: any) => void} the handler.
 */
export function createSettingsHandler({ read, write }) {
  return (req, res) => {
    /** @param {number} status - HTTP status. @param {object} payload - JSON reply. */
    const reply = (status, payload) => {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'access-control-allow-origin': '*',
        'access-control-allow-headers': `${CALLER_HEADER},content-type`,
      });
      res.end(JSON.stringify(payload));
    };
    if (req.method === 'GET') {
      const query = String(req.url ?? '');
      const at = query.indexOf('sessionId=');
      const sessionId = at < 0 ? '' : decodeURIComponent(query.slice(at + 'sessionId='.length).split('&')[0] ?? '');
      reply(200, { ok: true, fields: FIELDS, ...read(sessionId) });
      return;
    }
    if (req.method !== 'POST') {
      reply(405, { ok: false, why: 'method not allowed' });
      return;
    }
    if (req.headers?.[CALLER_HEADER] !== '1') {
      reply(403, { ok: false, why: `missing ${CALLER_HEADER}` });
      return;
    }
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      let parsed;
      try {
        parsed = body.trim() === '' ? {} : JSON.parse(body);
      } catch (error) {
        reply(400, { ok: false, why: `invalid JSON body: ${String(error?.message ?? error)}` });
        return;
      }
      const verdict = validateSettings(parsed);
      if (verdict.ok !== true) {
        reply(400, { ok: false, why: verdict.why });
        return;
      }
      reply(200, { ok: true, fields: FIELDS, ...write(verdict.patch) });
    });
  };
}

/**
 * Build the export route's handler: one JSON object with everything a person or an
 * agent needs to explain a decision.
 *
 * @param {object} deps - handler dependencies.
 * @param {(sessionId: string) => any} deps.read - the report body.
 * @returns {(req: any, res: any) => void} the handler.
 */
export function createReportHandler({ read }) {
  return (req, res) => {
    const reply = (status, payload) => {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'content-access': 'no-store',
        'access-control-allow-origin': '*',
      });
      res.end(JSON.stringify(payload, null, 2));
    };
    if (req.method !== 'GET') {
      reply(405, { ok: false, why: 'method not allowed' });
      return;
    }
    const query = String(req.url ?? '');
    const at = query.indexOf('sessionId=');
    const sessionId = at < 0 ? '' : decodeURIComponent(query.slice(at + 'sessionId='.length).split('&')[0] ?? '');
    reply(200, read(sessionId));
  };
}
