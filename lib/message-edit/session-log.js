/**
 * Reader for a stored DSH session log.
 *
 * A log is not one zstd stream containing the whole session. It is an
 * **append-only sequence of independent zstd frames**: the writer compresses each
 * batch of events into its own frame and appends it. Decoding the file as a single
 * stream therefore yields only the first frame — the session header — which is
 * exactly the trap that makes a real log look empty.
 *
 * So the reader walks frames by locating each frame's magic number, decodes each
 * independently, and concatenates the results. Frame boundaries are found by
 * scanning for the magic rather than by parsing frame headers, because a
 * compressed payload can contain the same four bytes; the decoder is the
 * authority on whether a candidate offset is a real boundary, so a candidate that
 * fails to decode ends the walk instead of corrupting it.
 *
 * @module dsh-plugin-message-edit/session-log
 */

import { readFileSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';

/** Standard zstd frame magic, little-endian. */
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];

/** Ceiling on one frame's decompressed size, guarding against a malformed header. */
const MAX_FRAME_BYTES = 256 * 1024 * 1024;

/**
 * Find every offset where a zstd frame appears to start.
 * @param {Buffer} buffer - the whole file.
 * @returns {number[]} candidate offsets, ascending.
 */
function frameOffsets(buffer) {
  const offsets = [];
  for (let index = 0; index + 3 < buffer.length; index += 1) {
    if (
      buffer[index] === ZSTD_MAGIC[0] &&
      buffer[index + 1] === ZSTD_MAGIC[1] &&
      buffer[index + 2] === ZSTD_MAGIC[2] &&
      buffer[index + 3] === ZSTD_MAGIC[3]
    ) {
      offsets.push(index);
    }
  }
  return offsets;
}

/**
 * Decode one stored session log.
 *
 * @param {string} path - absolute path to a `.jsonl.zstd` log.
 * @returns {{ header: any, events: any[], frames: number, skippedFrames: number }} the decoded session.
 * @throws when the file holds no readable frame.
 */
export function readSessionLog(path) {
  const buffer = readFileSync(path);
  let offsets = frameOffsets(buffer);
  if (offsets.length === 0) throw new Error(`no zstd frame in ${path}`);

  // A frame that cannot be decoded is a false boundary (the magic occurred inside
  // a payload). Restart the walk from just after it rather than trusting it.
  let skippedFrames = 0;
  /** @type {string[]} */
  let pieces = [];
  let cursor = 0;

  while (cursor < offsets.length) {
    const start = offsets[cursor];
    const end = cursor + 1 < offsets.length ? offsets[cursor + 1] : buffer.length;
    try {
      pieces.push(zstdDecompressSync(buffer.subarray(start, end), { maxOutputLength: MAX_FRAME_BYTES }).toString('utf8'));
      cursor += 1;
    } catch {
      skippedFrames += 1;
      // Drop the candidate and retry the same physical region against the next one.
      offsets = offsets.filter((offset, index) => index !== cursor);
    }
  }

  const text = pieces.join('');
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  if (lines.length === 0) throw new Error(`empty log ${path}`);

  const header = JSON.parse(lines[0]);
  const events = [];
  for (const line of lines.slice(1)) {
    try {
      events.push(JSON.parse(line));
    } catch {
      // A torn tail line is the documented crash artifact; everything before it
      // is still a valid prefix.
      break;
    }
  }
  return { header, events, frames: pieces.length, skippedFrames };
}

/**
 * Whether a log's stored events form the contiguous seq run a reconstruction requires.
 * @param {readonly any[]} events - decoded events.
 * @returns {boolean} true when seqs run 0..n-1 with no gap.
 */
export function isContiguous(events) {
  for (let index = 0; index < events.length; index += 1) {
    if (events[index]?.seq !== index) return false;
  }
  return true;
}
