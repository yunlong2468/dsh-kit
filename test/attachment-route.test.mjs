/**
 * The attachment upload route: raw bytes in, one durable content block out.
 *
 * This is the seam an edited message needs to change its attachments at all — a
 * `user/message` cites `attachmentId`, so the browser cannot build the block itself.
 *
 * Run: node test/run.mjs
 * @module test/attachment-route.test
 */

import assert from 'node:assert/strict';
import {
  ATTACHMENT_PATH,
  createAttachmentRouteHandler,
  isIssuedAttachment,
  resetIssuedAttachments,
} from '../lib/message-edit/attachment.js';

let passed = 0;
const failures = [];
/**
 * Register and run one check.
 * @param {string} name - what it proves.
 * @param {() => Promise<void> | void} fn - body.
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

/** A request stand-in: headers plus a body emitted in two chunks. */
function fakeRequest(headers, body) {
  const handlers = new Map();
  return {
    method: 'POST',
    headers,
    on(event, handler) { handlers.set(event, handler); return this; },
    send() {
      const buffer = Buffer.from(body);
      const half = Math.floor(buffer.length / 2);
      handlers.get('data')?.(buffer.subarray(0, half));
      handlers.get('data')?.(buffer.subarray(half));
      handlers.get('end')?.();
    },
  };
}

/** A response stand-in that records status and body. */
function fakeResponse() {
  return {
    status: 0,
    body: '',
    writeHead(status) { this.status = status; },
    end(body) { this.body = body ?? ''; },
  };
}

/** One flush, enough for the async handler to answer. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** An attachment store stub that returns content-addressed refs. */
function fakeStore() {
  const saved = [];
  return {
    saved,
    imageLimits: { maxImageBytes: 1024, mediaTypes: ['image/png', 'image/jpeg'] },
    async saveImage(input) {
      saved.push({ kind: 'image', ...input });
      return { attachmentId: 'sha256:img', mediaType: input.mediaType, bytes: input.data.length, width: 2, height: 2, ...(input.name === undefined ? {} : { name: input.name }) };
    },
    async saveFile(input) {
      saved.push({ kind: 'file', ...input });
      return { attachmentId: 'sha256:file', name: input.name ?? 'file', bytes: input.data.length };
    },
  };
}

/**
 * Run one request through the handler.
 * @param {object} options - headers, body and store override.
 * @returns {Promise<{ res: any, saved: any[], json: any }>} outcome.
 */
async function call({ headers, body = 'abc', store = fakeStore(), method = 'POST' }) {
  resetIssuedAttachments();
  const handler = createAttachmentRouteHandler({ resolveAttachments: () => store });
  const req = fakeRequest(headers, body);
  req.method = method;
  const res = fakeResponse();
  await handler(req, res);
  await flush();
  let json;
  try { json = JSON.parse(res.body); } catch { json = res.body; }
  return { res, saved: store.saved, json };
}

test('the route sits beside the edit route', () => {
  assert.equal(ATTACHMENT_PATH, '/message-edit/attachment');
});

test('a GET is refused', async () => {
  const { res } = await call({ method: 'GET', headers: {} });
  assert.equal(res.status, 405);
});

test('a call without the caller header is refused', async () => {
  const { res, saved } = await call({ headers: { 'x-attachment-kind': 'image', 'content-type': 'image/png' } });
  assert.equal(res.status, 403);
  assert.equal(saved.length, 0);
});

test('an image upload answers with the durable block and issues its id', async () => {
  const { res, json, saved } = await call({
    headers: {
      'x-message-edit': '1',
      'x-attachment-kind': 'image',
      'x-attachment-name': encodeURIComponent('图 1.png'),
      'content-type': 'image/png',
    },
    body: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
  });
  assert.equal(res.status, 200);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].kind, 'image');
  assert.equal(saved[0].mediaType, 'image/png');
  assert.equal(saved[0].name, '图 1.png');
  assert.deepEqual(json.block.type, 'image');
  assert.equal(json.block.attachment.attachmentId, 'sha256:img');
  assert.equal(isIssuedAttachment('sha256:img'), true);
});

test('a file upload answers with a file block', async () => {
  const { json, saved } = await call({
    headers: {
      'x-message-edit': '1',
      'x-attachment-kind': 'file',
      'x-attachment-name': 'notes.txt',
      'content-type': 'application/octet-stream',
    },
    body: Buffer.from('hello'),
  });
  assert.equal(saved[0].kind, 'file');
  assert.equal(json.block.type, 'file');
  assert.equal(json.block.attachment.name, 'notes.txt');
});

test('an unsupported image type is refused before anything is stored', async () => {
  const { res, saved } = await call({
    headers: { 'x-message-edit': '1', 'x-attachment-kind': 'image', 'content-type': 'image/bmp' },
  });
  assert.equal(res.status, 415);
  assert.equal(saved.length, 0);
});

test('an empty body is refused', async () => {
  const { res } = await call({
    headers: { 'x-message-edit': '1', 'x-attachment-kind': 'file' },
    body: Buffer.alloc(0),
  });
  assert.equal(res.status, 400);
});

test('an image over the store limit is refused', async () => {
  const store = fakeStore();
  store.imageLimits.maxImageBytes = 2;
  const { res, saved } = await call({
    headers: { 'x-message-edit': '1', 'x-attachment-kind': 'image', 'content-type': 'image/png' },
    body: Buffer.from([1, 2, 3, 4]),
    store,
  });
  assert.equal(res.status, 413);
  assert.equal(saved.length, 0);
});

test('no attachment store answers 503', async () => {
  const handler = createAttachmentRouteHandler({ resolveAttachments: () => undefined });
  const req = fakeRequest({ 'x-message-edit': '1', 'x-attachment-kind': 'file' }, 'x');
  const res = fakeResponse();
  await handler(req, res);
  assert.equal(res.status, 503);
});

console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
