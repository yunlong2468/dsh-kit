/**
 * Record the bytes this process actually sends to the provider.
 *
 * The plugin's own `dumpRequest` records the *options* the harness hands to the adapter,
 * which is not the wire body: the adapter adds `thinking`, rewrites tools, moves system
 * messages, and sets headers. When a replay of those options passes but the real call is
 * refused, the difference lives exactly there — so this dumps the request the network
 * sees, headers included.
 *
 * Temporary diagnostic: mounted only while `dumpWire` names a file.
 *
 * @module dsh-kit/refusal-reverse/wire
 */

import { appendFileSync } from 'node:fs';

/** Marks the patched fetch, so mounting twice cannot double-wrap it. */
export const WIRE_PATCH = Symbol.for('dsh.refusal-reverse.wire-patch');

/**
 * Header pairs of one request, as a plain object.
 * @param {any} headers - Headers instance, array of pairs, or record.
 * @returns {Record<string, string>} plain header map.
 */
function headerMap(headers) {
  const out = {};
  if (headers === undefined || headers === null) return out;
  try {
    if (typeof headers.entries === 'function') {
      for (const [name, value] of headers.entries()) out[String(name)] = String(value);
      return out;
    }
    if (Array.isArray(headers)) {
      for (const pair of headers) {
        if (Array.isArray(pair) && pair.length === 2) out[String(pair[0])] = String(pair[1]);
      }
      return out;
    }
    for (const [name, value] of Object.entries(headers)) out[String(name)] = String(value);
  } catch {
    /* a header shape we cannot read is not worth failing a request over */
  }
  return out;
}

/**
 * Install the recorder on this process's `fetch`.
 *
 * Only Messages-endpoint calls are recorded, and the credential headers are kept: a
 * byte-identical replay needs them, and the file never leaves the machine.
 *
 * @param {string} path - file to append JSON lines to.
 * @param {(entry: any) => void} [trace] - optional trace sink.
 * @returns {() => void} uninstall.
 */
export function installWireDump(path, trace = () => {}) {
  if (typeof path !== 'string' || path === '') return () => {};
  const scope = globalThis;
  if (scope[WIRE_PATCH] !== undefined) return scope[WIRE_PATCH].dispose;

  const original = scope.fetch;
  if (typeof original !== 'function') return () => {};

  const patchedFetch = async function patchedFetch(input, init) {
    try {
      const url = typeof input === 'string' ? input : String(input?.url ?? '');
      const body = typeof init?.body === 'string' ? init.body : undefined;
      if (url.includes('/messages') && body !== undefined) {
        appendFileSync(path, `${JSON.stringify({
          at: new Date().toISOString(),
          url,
          method: String(init?.method ?? 'POST'),
          headers: headerMap(init?.headers),
          body,
        })}\n`);
      }
    } catch (error) {
      trace({ event: 'wire-dump-failed', message: String(error?.message ?? error) });
    }
    return original(input, init);
  };

  scope.fetch = patchedFetch;
  const handle = {
    dispose() {
      if (scope.fetch === patchedFetch) scope.fetch = original;
      delete scope[WIRE_PATCH];
    },
  };
  scope[WIRE_PATCH] = handle;
  return handle.dispose;
}
