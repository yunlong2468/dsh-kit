/**
 * The edit primitive's attachment contract: an edit carries the message's own blocks
 * unless the caller supplies the editor's list, and it refuses an id this plugin did
 * not issue.
 *
 * The failure this locks is the one the editor had before: a message's image could be
 * kept by a text fix, but never removed or replaced, because the rewrite took the
 * original blocks unconditionally.
 *
 * Run: node test/run.mjs
 * @module test/edit.test
 */

import assert from 'node:assert/strict';
import { editUserMessage } from '../lib/message-edit/edit.js';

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

/** One durable image block, shaped like the surface carries it. */
const IMAGE = {
  type: 'image',
  attachment: { attachmentId: 'sha256:old', mediaType: 'image/png', bytes: 10, width: 2, height: 2, name: 'a.png' },
};
/** One durable file block. */
const FILE = { type: 'file', attachment: { attachmentId: 'sha256:doc', name: 'a.txt', bytes: 5 } };
/** A block the upload route would have issued. */
const UPLOADED = {
  type: 'image',
  attachment: { attachmentId: 'sha256:new', mediaType: 'image/png', bytes: 12, width: 3, height: 3, name: 'b.png' },
};

/**
 * A session stub with just the surface and append semantics the primitive uses.
 *
 * @param {any[]} content - the original user message's content blocks.
 * @returns {any} the stub.
 */
function fakeSession(content) {
  /** @type {Map<number, any>} */
  const events = new Map();
  events.set(1, { type: 'system/message', seq: 1, data: { content: [{ type: 'text', text: 'system' }] } });
  events.set(5, { type: 'user/message', seq: 5, data: { role: 'user', source: { kind: 'user' }, content } });
  events.set(6, { type: 'assistant/message', seq: 6, data: { message: { role: 'assistant', content: [] } } });
  let seq = 6;
  const session = {
    // `session.surface.nodes` is an array of seq numbers, not of node objects.
    surface: { nodes: [1, 5, 6] },
    seq: 6,
    eventAt: (target) => events.get(target),
    append(type, data, meta) {
      seq += 1;
      const event = { type, seq, data, ...meta };
      events.set(seq, event);
      const op = meta?.surfaceOp;
      if (op?.op === 'replace') {
        session.surface.nodes = session.surface.nodes.filter((node) => node < op.startSeq || node > op.endSeq);
      }
      session.surface.nodes.push(seq);
      session.seq = seq;
      return event;
    },
  };
  return { session, events };
}

test('a plain text edit keeps the message’s own attachments', () => {
  const { session } = fakeSession([{ type: 'text', text: 'old' }, IMAGE, FILE]);
  const result = editUserMessage(session, 5, 'new');
  assert.equal(result.ok, true);
  assert.equal(result.attachments, 2);
  const written = session.eventAt(result.seq).data.content;
  assert.deepEqual(written.map((block) => block.type), ['text', 'image', 'file']);
  assert.equal(written[0].text, 'new');
});

test('the editor can drop an attachment', () => {
  const { session } = fakeSession([{ type: 'text', text: 'old' }, IMAGE, FILE]);
  const result = editUserMessage(session, 5, 'new', { attachments: [FILE] });
  assert.equal(result.ok, true);
  assert.equal(result.attachments, 1);
  const written = session.eventAt(result.seq).data.content;
  assert.deepEqual(written.map((block) => block.type), ['text', 'file']);
});

test('the editor can add an attachment this plugin uploaded', () => {
  const { session } = fakeSession([{ type: 'text', text: 'old' }]);
  const result = editUserMessage(session, 5, 'new', {
    attachments: [UPLOADED],
    isAllowed: (id) => id === UPLOADED.attachment.attachmentId,
  });
  assert.equal(result.ok, true);
  assert.equal(result.attachments, 1);
  const written = session.eventAt(result.seq).data.content;
  assert.equal(written[1].attachment.attachmentId, 'sha256:new');
});

test('an attachment nobody issued is refused, not silently dropped', () => {
  const { session } = fakeSession([{ type: 'text', text: 'old' }, IMAGE]);
  const result = editUserMessage(session, 5, 'new', {
    attachments: [UPLOADED],
    isAllowed: () => false,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'unknown-attachment');
});

test('a malformed block is refused', () => {
  const { session } = fakeSession([{ type: 'text', text: 'old' }]);
  const result = editUserMessage(session, 5, 'new', { attachments: [{ type: 'text', text: 'x' }] });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'invalid-attachment');
});

test('an empty draft never reaches the surface', () => {
  const { session } = fakeSession([{ type: 'text', text: 'old' }]);
  assert.equal(editUserMessage(session, 5, '   ').reason, 'empty-text');
});

console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
