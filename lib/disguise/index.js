/**
 * The disguise plugin: keep the harness identity out of provider requests.
 *
 * Bisected against the live provider on 2026-12-01: the exact bytes DSH sends are refused
 * while they carry `user-agent` **and** `x-deepseek-harness-*`, and pass once both are gone
 * — removing either alone still refuses. The conversation is untouched; only the
 * identification is, and only for the presets that opted in.
 *
 * It lives outside the guard on purpose: hiding the identity is a transport decision, not a
 * judgement about a reply, and it must be switchable (and configurable) on its own.
 *
 * @module dsh-kit/disguise
 */

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { presetOf } from '../refusal-reverse/index.js';
import { IDENTITY_HEADERS, NEUTRAL_USER_AGENT, anonymizeHeaders, installAnonymize } from './anonymize.js';

/** Re-exported so the plugin's tests and callers read one module. */
export { IDENTITY_HEADERS, NEUTRAL_USER_AGENT, anonymizeHeaders, installAnonymize };

/** Cordis plugin name. */
export const name = 'disguise';

/** Display name shown in the kit's language files. */
export const displayName = '伪装';

/** Route the composer switch reads and writes. */
export const DISGUISE_PATH = '/disguise/policy';

/** Header the composer sends so a stray POST from another page cannot flip the switch. */
export const CALLER_HEADER = 'x-disguise';

/** Defaults; every one of them can be set from the preset row. */
export const DEFAULTS = Object.freeze({
  /** Presets this plugin serves. The switch and the rewrite both stay inside them. */
  presets: Object.freeze(['strict', 'ptc-unrestricted', 'cordis-unrestricted']),
  /** Whether the rewrite is armed. The composer lever flips this at runtime. */
  enabled: true,
  /** User agent sent instead of the harness one; empty sends none. */
  userAgent: NEUTRAL_USER_AGENT,
  /** Header names to drop. */
  drop: IDENTITY_HEADERS,
  /** Where trace lines go; empty appends to the kit's debug.log. */
  traceFile: '',
});

/**
 * Merge raw row config over the defaults.
 * @param {any} raw - row config.
 * @returns {typeof DEFAULTS & { presets: string[], drop: string[] }} resolved config.
 */
export function normalizeConfig(raw) {
  const input = raw !== null && typeof raw === 'object' ? raw : {};
  const presets = Array.isArray(input.presets) && input.presets.length > 0
    ? input.presets.filter((preset) => typeof preset === 'string' && preset !== '')
    : [...DEFAULTS.presets];
  return {
    presets,
    enabled: typeof input.enabled === 'boolean' ? input.enabled : DEFAULTS.enabled,
    userAgent: typeof input.userAgent === 'string' ? input.userAgent : DEFAULTS.userAgent,
    drop: Array.isArray(input.drop) && input.drop.length > 0
      ? input.drop.filter((entry) => typeof entry === 'string')
      : [...DEFAULTS.drop],
    traceFile: typeof input.traceFile === 'string' ? input.traceFile : DEFAULTS.traceFile,
  };
}

/**
 * Path of the switch's own state file, beside the profile.
 * @param {any} ctx - plugin context.
 * @returns {string} absolute path.
 */
export function statePathOf(ctx) {
  let base = '';
  try {
    const profile = ctx?.get?.('profileContext');
    if (typeof profile?.dir === 'string' && profile.dir !== '') base = profile.dir;
  } catch {
    /* fall through */
  }
  if (base === '') base = process.env.DSH_PROFILE_DIR ?? '';
  if (base === '') base = join(homedir(), '.dsh');
  return join(base, 'disguise.json');
}

/**
 * Read the persisted switch.
 * @param {string} file - state file.
 * @returns {{ enabled?: boolean } | null} stored fields, or null.
 */
export function readState(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return typeof parsed?.enabled === 'boolean' ? { enabled: parsed.enabled } : null;
  } catch {
    return null;
  }
}

/**
 * Persist the switch, merging with what is already there.
 * @param {string} file - state file.
 * @param {{ enabled?: boolean }} patch - fields to write.
 * @returns {boolean} whether it landed.
 */
export function writeState(file, patch) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    let current = {};
    try {
      current = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      current = {};
    }
    const next = {
      version: 1,
      ...(typeof current?.enabled === 'boolean' ? { enabled: current.enabled } : {}),
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * Build the handler the composer switch uses.
 *
 * `GET` reports whether this session may show the switch and what the current state is;
 * `POST` flips it, applies it to the next request, and persists it.
 *
 * @param {object} deps - dependencies.
 * @param {(sessionId: string) => { enabled: boolean, active: boolean }} deps.read - live state.
 * @param {(patch: { enabled: boolean }) => { enabled: boolean }} deps.write - apply and persist.
 * @returns {(req: any, res: any) => void} the handler.
 */
export function createHandler({ read, write }) {
  return (req, res) => {
    /** @param {number} status - HTTP status. @param {object} payload - reply body. */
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
      const current = read(sessionId);
      reply(200, { ok: true, enabled: current.enabled !== false, active: current.active === true });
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
      if (typeof parsed?.enabled !== 'boolean') {
        reply(400, { ok: false, why: 'enabled must be true or false' });
        return;
      }
      reply(200, { ok: true, enabled: write({ enabled: parsed.enabled }).enabled });
    });
  };
}

/**
 * Install the plugin for one preset row.
 *
 * The rewrite is mounted once per context; the switch decides per request, so flipping the
 * lever takes effect on the next call without a restart.
 *
 * @param {any} ctx - plugin context.
 * @param {any} rawConfig - row config.
 */
export function apply(ctx, rawConfig) {
  const cfg = normalizeConfig(rawConfig);
  const trace = (entry) => {
    try {
      const line = `${JSON.stringify({ at: new Date().toISOString(), kind: 'disguise', ...entry })}\n`;
      appendFileSync(
        cfg.traceFile !== '' ? cfg.traceFile : fileURLToPath(new URL('../../debug.log', import.meta.url)),
        line,
      );
    } catch {
      /* tracing must never break a request */
    }
  };

  const stateFile = statePathOf(ctx);
  const stored = readState(stateFile);
  if (stored !== null) {
    cfg.enabled = stored.enabled;
    trace({ event: 'state-restored', enabled: stored.enabled, file: stateFile });
  }

  const guardedSessions = new Set();

  /**
   * Whether one session runs under a configured preset.
   * @param {string} sessionId - session to test.
   * @returns {boolean} true when this plugin serves it.
   */
  const serves = (sessionId) => {
    if (typeof sessionId !== 'string' || sessionId === '') return false;
    if (guardedSessions.has(sessionId)) return true;
    let session;
    try {
      session = ctx.get?.('sessions')?.get?.(sessionId);
    } catch {
      session = undefined;
    }
    const preset = presetOf(ctx, session);
    const presetName = typeof preset === 'string' ? preset : String(preset?.id ?? preset?.name ?? '');
    const served = presetName !== '' && cfg.presets.includes(presetName);
    if (served) guardedSessions.add(sessionId);
    return served;
  };

  trace({ event: 'apply', presets: cfg.presets, enabled: cfg.enabled, userAgent: cfg.userAgent, drop: cfg.drop });

  const dispose = installAnonymize({
    userAgent: cfg.userAgent,
    drop: cfg.drop,
    enabled: () => cfg.enabled,
    enabledFor: (sessionId) => serves(sessionId),
  }, trace);
  ctx.effect(() => dispose, 'disguise: request rewriter');

  const handler = createHandler({
    read: (sessionId) => {
      const active = serves(sessionId);
      trace({ event: 'state-get', sessionId: String(sessionId ?? ''), active, enabled: cfg.enabled });
      return { enabled: cfg.enabled, active };
    },
    write: (patch) => {
      cfg.enabled = patch.enabled;
      writeState(stateFile, patch);
      trace({ event: 'state-changed', enabled: cfg.enabled, file: stateFile });
      return { enabled: cfg.enabled };
    },
  });

  ctx.inject?.(['webServer'], (webCtx) => {
    const webServer = webCtx?.webServer ?? webCtx?.get?.('webServer');
    if (webServer === undefined) return;
    const register = () => webServer.register({ kind: 'exact', path: DISGUISE_PATH, auth: 'anonymous', handler });
    if (typeof webCtx?.effect === 'function') webCtx.effect(register, 'disguise: policy route');
    else register();
  });

}
