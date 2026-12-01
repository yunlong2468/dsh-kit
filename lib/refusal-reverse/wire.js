/**
 * Record the bytes this process actually sends to the provider.
 *
 * The plugin's own `dumpRequest` records the *options* the harness hands to the adapter,
 * which is not the wire body: the adapter adds `thinking`, rewrites tools, moves system
 * messages, and sets headers. When a replay of those options passes but the real call is
 * refused, the difference lives exactly there — so this dumps the request the network
 * sees, headers included.
 *
 * The body arrives in whatever shape the adapter used: a JSON string, a byte buffer, or a
 * stream. A stream cannot be read without consuming it, so it is reported and skipped
 * instead of being silently ignored — that is how a missing capture is diagnosed.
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
 * Read one request body into text, when its shape allows it.
 * @param {any} body - the fetch body.
 * @returns {{ kind: string, text?: string }} body kind and text when readable.
 */
function readBody(body) {
  if (body === undefined || body === null) return { kind: 'none' };
  if (typeof body === 'string') return { kind: 'string', text: body };
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
    return { kind: 'form', text: body.toString() };
  }
  if (typeof Uint8Array !== 'undefined' && body instanceof Uint8Array) {
    try {
      return { kind: 'bytes', text: new TextDecoder().decode(body) };
    } catch {
      return { kind: 'bytes' };
    }
  }
  if (typeof ArrayBuffer !== 'undefined' && body instanceof ArrayBuffer) {
    try {
      return { kind: 'arraybuffer', text: new TextDecoder().decode(new Uint8Array(body)) };
    } catch {
      return { kind: 'arraybuffer' };
    }
  }
  if (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream) return { kind: 'stream' };
  if (typeof body === 'object' && typeof body.pipe === 'function') return { kind: 'nodestream' };
  return { kind: typeof body };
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
  if (typeof original !== 'function') {
    trace({ event: 'wire-dump-failed', message: 'globalThis.fetch is not a function' });
    return () => {};
  }

  let seen = 0;

  const patchedFetch = async function patchedFetch(input, init) {
    try {
      const url = typeof input === 'string' ? input : String(input?.url ?? '');
      if (url.includes('/messages')) {
        seen += 1;
        // The adapter may hand over a Request object, in which case the body lives on it
        // and `init` is empty. Cloning tees the stream, so the real request is untouched.
        let body = readBody(init?.body);
        let headers = headerMap(init?.headers);
        let method = String(init?.method ?? 'POST');
        if (body.text === undefined && typeof input === 'object' && input !== null && typeof input.clone === 'function') {
          try {
            const clone = input.clone();
            headers = { ...headerMap(clone.headers), ...headers };
            method = String(clone.method ?? method);
            body = { kind: 'request-clone', text: await clone.text() };
          } catch (error) {
            trace({ event: 'wire-seen', url, bodyKind: 'request-clone-failed', note: String(error?.message ?? error) });
          }
        }
        if (body.text === undefined) {
          trace({ event: 'wire-seen', url, bodyKind: body.kind, note: 'body not readable, nothing written' });
        } else {
          appendFileSync(path, `${JSON.stringify({
            at: new Date().toISOString(),
            url,
            method,
            headers,
            body: body.text,
          })}\n`);
        }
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
      trace({ event: 'wire-dump-disposed', seen });
    },
  };
  scope[WIRE_PATCH] = handle;
  return handle.dispose;
}
