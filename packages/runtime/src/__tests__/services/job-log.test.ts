import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readLogChunk, sealJobLog } from '../../services/job-log.js';
import { jobRedaction, noteRunSecrets } from '../../services/job-secrets.js';

const VALUE = 'secret-value-0123456789';
const CAP = 128 * 1024;
let dir: string;
let log: string;
const job = () => ({ id: 'job-log', threadId: 'thread-log', userId: 'user-log', logPath: log });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'job-log-'));
  log = join(dir, 'log');
  noteRunSecrets('thread-log', [{ name: 'TOKEN', value: VALUE }]);
});
afterEach(() => {
  noteRunSecrets('thread-log', []);
  rmSync(dir, { recursive: true, force: true });
});

/** The whole log as a reader puts it together, one read after another. */
function readAll(from = 0): string {
  let offset = from;
  let text = '';
  for (let reads = 0; reads < 10; reads += 1) {
    const chunk = readLogChunk(log, offset, jobRedaction(job()), false);
    text += chunk.output;
    offset = chunk.offset;
    if (offset >= chunk.size) return text;
  }
  throw new Error('the log is never read to its end');
}

test('a value across two reads is redacted, wherever the first one ends', () => {
  for (const before of [CAP - VALUE.length - 1, CAP - 12, CAP - 1, CAP]) {
    writeFileSync(log, `${'x'.repeat(before)}${VALUE} end`);
    expect(readAll()).toBe(`${'x'.repeat(before)}[secret:TOKEN] end`);
  }
});

test('a value a running command has half printed waits for the rest', () => {
  writeFileSync(log, `a ${VALUE.slice(0, 9)}`);
  const first = readLogChunk(log, 0, jobRedaction(job()), true);
  expect(first).toMatchObject({ output: 'a ', offset: 2 });
  writeFileSync(log, `a ${VALUE} b`);
  const next = readLogChunk(log, first.offset, jobRedaction(job()), true);
  expect(next.output).toBe('[secret:TOKEN] b');
  // One that ended printed all there is.
  writeFileSync(log, 'yes');
  expect(readLogChunk(log, 0, jobRedaction(job()), false)).toMatchObject({ output: 'yes' });
});

test('a read that starts inside a value starts after it', () => {
  writeFileSync(log, `${VALUE} end`);
  expect(readAll(7)).toBe(' end');
});

test('an ended log keeps its length and holds no value, one across two blocks included', () => {
  const block = 1024 * 1024;
  const text = `${'x'.repeat(block - 5)}${VALUE}y${VALUE}`;
  writeFileSync(log, text);
  sealJobLog(job());
  const sealed = readFileSync(log, 'utf8');
  expect(sealed.length).toBe(text.length);
  expect(sealed.includes(VALUE)).toBe(false);
  expect(sealed.endsWith('[secret:TOKEN]*********y[secret:TOKEN]*********')).toBe(true);
});

test.skipIf(process.platform === 'win32')('a link in place of the log is not written', () => {
  const other = join(dir, 'other');
  writeFileSync(other, VALUE);
  symlinkSync(other, log);
  expect(() => sealJobLog(job())).toThrow();
  expect(readFileSync(other, 'utf8')).toBe(VALUE);
});
