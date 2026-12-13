/**
 * Plugin-record writer that spans the DSH hosts this kit supports.
 *
 * A guard decision happens between the model and the session, so the trajectory
 * shows one generation: nothing says a reply was discarded, why, or that a retry
 * replaced it. A plugin record is the shape that fixes that — log-only, so it
 * never reaches the model, and part of the session log, so the session view can
 * render it.
 *
 * Where that writer lives changed between hosts:
 *
 *   0.2.x  `appendPluginRecord` was exported by `@deepseek-ai/dsh-session`
 *   0.3.0  `@deepseek-ai/dsh-session` stopped being a plugin; the store package
 *          `@deepseek-ai/dsh-session-store` owns `ctx.sessions` and exports
 *          `appendPluginRecord` together with `pluginRecordOf`
 *
 * Both are tried in that order, so one build serves either host. The order
 * matters: each module commits through the private hook its own `Session` class
 * installs, so the copy that belongs to the live session is the store's, and the
 * legacy module is only a fallback for hosts that still ship it.
 *
 * A record must never disturb a model call, so every failure path here is silent.
 *
 * @module dsh-kit/plugin-record
 */

/** Module specifiers that ever exported the writer, newest owner first. */
const WRITER_MODULES = ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session'];

/**
 * Resolved writer, or null once the host is known to have none.
 *
 * @type {((session: any, type: string, data: unknown) => number) | null | undefined}
 */
let writer;

/**
 * Import one module without letting a missing package escape.
 *
 * @param {string} specifier - bare package specifier.
 * @returns {Promise<any>} the module namespace, or undefined when unavailable.
 */
async function importQuietly(specifier) {
  try {
    return await import(specifier);
  } catch {
    /* not installed on this host */
    return undefined;
  }
}

/**
 * Find the host's plugin-record writer, once per process.
 *
 * @returns {Promise<((session: any, type: string, data: unknown) => number) | null>} the writer, or null.
 */
async function resolveWriter() {
  if (writer !== undefined) return writer;
  for (const specifier of WRITER_MODULES) {
    const loaded = await importQuietly(specifier);
    const candidate = loaded?.appendPluginRecord;
    if (typeof candidate === 'function') {
      writer = candidate;
      return writer;
    }
  }
  writer = null;
  return writer;
}

/**
 * Append one plugin record to a session log.
 *
 * @param {any} session - the live session the record belongs to.
 * @param {string} type - record type, `plugin:<name>/<event>`.
 * @param {Record<string, unknown>} data - JSON-serializable payload.
 * @returns {Promise<boolean>} whether the record was written.
 */
export async function appendPluginRecord(session, type, data) {
  if (session === undefined || session === null) return false;
  try {
    const append = await resolveWriter();
    if (append === null) return false;
    append(session, type, data);
    return true;
  } catch {
    /* a status record must never disturb a model call */
    return false;
  }
}
