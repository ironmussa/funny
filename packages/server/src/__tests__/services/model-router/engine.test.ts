import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createRouterEngine, type RouterEngine } from '../../../services/model-router/engine.js';

const question = (prompt: string, pinned = false) => ({ prompt, pinned, messages: [] });

let dir = '';
let engine: RouterEngine | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'funny-router-engine-'));
});
afterEach(() => {
  engine?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const startsFile = () => join(dir, 'starts');
const starts = () => readFileSync(startsFile(), 'utf8').length;

function makeEngine(mode = 'ok', times: { answerMs?: number; idleMs?: number } = {}) {
  engine = createRouterEngine({
    workerPath: join(import.meta.dir, 'fake-worker.ts'),
    installDir: `${mode}:${startsFile()}`,
    answerMs: 5_000,
    ...times,
  });
  return engine;
}

test('questions asked while the process starts are all answered by that one process', async () => {
  const router = makeEngine();
  const answers = await Promise.all([
    router.route(question('a')),
    router.route(question('b', true)),
  ]);
  expect(answers.map((answer) => answer._unsafeUnwrap().tier)).toEqual(['efficient', 'capable']);
  expect(starts()).toBe(1);
});

test('the process gets none of the server’s environment', async () => {
  process.env.FUNNY_TEST_SECRET = 'x';
  try {
    const answer = await makeEngine().route(question('a'));
    expect(answer._unsafeUnwrap().difficulty).toBe(0);
  } finally {
    delete process.env.FUNNY_TEST_SECRET;
  }
});

test('a question without an answer ends in time and the process goes on', async () => {
  const router = makeEngine();
  await router.route(question('warm up'));
  engine?.stop();
  const quick = makeEngine('ok', { answerMs: 1_500 });
  expect((await quick.route(question('hang')))._unsafeUnwrapErr()).toBe('timeout');
  expect((await quick.route(question('a'))).isOk()).toBe(true);
  expect(starts()).toBe(2);
});

test('a refused question is an error of that question alone', async () => {
  const router = makeEngine();
  expect((await router.route(question('refuse')))._unsafeUnwrapErr()).toBe('refused');
  expect((await router.route(question('a'))).isOk()).toBe(true);
});

test('a crash answers who waited at once, and the next question starts a new process', async () => {
  const router = makeEngine();
  expect((await router.route(question('crash')))._unsafeUnwrapErr()).toBe('unavailable');
  expect((await router.route(question('a'))).isOk()).toBe(true);
  expect(starts()).toBe(2);
});

test('a process that cannot start is not started again at every question', async () => {
  const router = makeEngine('broken');
  expect((await router.route(question('a')))._unsafeUnwrapErr()).toBe('unavailable');
  expect((await router.route(question('a')))._unsafeUnwrapErr()).toBe('unavailable');
  expect(starts()).toBe(1);
});

test('more questions than the process can hold are refused, not queued', async () => {
  const router = makeEngine('ok', { answerMs: 1_500 });
  const waiting = Array.from({ length: 32 }, () => router.route(question('hang')));
  expect((await router.route(question('a')))._unsafeUnwrapErr()).toBe('overloaded');
  await Promise.all(waiting);
});

test('an idle process is stopped and the next question starts another', async () => {
  const router = makeEngine('ok', { idleMs: 400 });
  await router.route(question('a'));
  await Bun.sleep(700);
  expect((await router.route(question('a'))).isOk()).toBe(true);
  expect(starts()).toBe(2);
});

test('a process is not idle while a question waits for it', async () => {
  // Ready after 800 ms, long past the idle limit.
  const router = makeEngine('slow', { idleMs: 50 });
  expect((await router.route(question('a'))).isOk()).toBe(true);
});

test('a question that timed out before the process was ready is never sent to it', async () => {
  const router = makeEngine('slow', { answerMs: 300 });
  // Sent late, this one would end the process before it answers the next.
  expect((await router.route(question('crash')))._unsafeUnwrapErr()).toBe('timeout');
  const deadline = Date.now() + 10_000;
  let answered = false;
  while (!answered && Date.now() < deadline) {
    answered = (await router.route(question('a'))).isOk();
  }
  expect(answered).toBe(true);
  expect(starts()).toBe(1);
});
