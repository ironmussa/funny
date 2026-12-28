// A reporter for Node's built-in test runner (`node --test`) that prints the
// same progress events as `vitest-progress-reporter.mjs`: `##funny-test ` +
// JSON (`TestEvent` in `@funny/shared/checks`), one per line.
//
// The check runner adds it through NODE_OPTIONS (`nodeTestEnv` in runner.ts),
// since node takes no option after a script's file arguments. It is loaded by
// the `node --test` process alone, before it starts the test files, and takes
// itself out of NODE_OPTIONS there: neither the test files nor a node a test
// starts see it.
//
// It runs in any project's own node (18.15 or newer), so it imports only
// node's modules: plain JS, copied next to the runtime bundle.

import { relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Keep in sync with `TEST_EVENT_PREFIX` in `@funny/shared/checks` (tested). */
export const TEST_EVENT_PREFIX = '##funny-test ';

/** The options `nodeTestEnv` added to NODE_OPTIONS, exactly. */
const ADDED_OPTIONS = 'FUNNY_NODE_TEST_OPTIONS';
const added = process.env[ADDED_OPTIONS];
if (added) {
  const rest = (process.env.NODE_OPTIONS ?? '').replace(added, '').trim();
  if (rest) process.env.NODE_OPTIONS = rest;
  else delete process.env.NODE_OPTIONS;
  delete process.env[ADDED_OPTIONS];
}

/** The name of a test file's own result: it crashed, or it has no tests. */
const WHOLE_FILE = '(whole file)';
/** Error output kept per file, to say why one crashed. */
const STDERR_MAX = 16_000;

const line = (event) => `${TEST_EVENT_PREFIX}${JSON.stringify(event)}\n`;

// Forward slashes on every platform, so a file reads the same in the summary.
const fileOf = (path) => (path ? relative(process.cwd(), path).split(sep).join('/') : '');

/** A test file's own entry, which node reports as a top-level test named after its path. */
const isFileEntry = (data) =>
  data.nesting === 0 && Boolean(data.file && data.name) && resolve(data.name) === data.file;

/** The first line of `text` that points into `file`, by path or by URL. */
function lineIn(text, file) {
  for (const name of [pathToFileURL(file).href, file]) {
    const at = text.indexOf(`${name}:`);
    const number = at === -1 ? NaN : parseInt(text.slice(at + name.length + 1), 10);
    if (number > 0) return number;
  }
  return undefined;
}

/** `Expected values to be strictly equal:\n\n1 !== 2` in one line. */
function oneLine(message) {
  const [first = 'failed', second] = message.split('\n').flatMap((text) => text.trim() || []);
  // A diff's legend says nothing without the diff.
  const detail =
    first.endsWith(':') && second && !second.startsWith('+ actual') ? ` ${second}` : '';
  return `${first}${detail}`.replace(/:$/, '').slice(0, 300);
}

/** A failed test's error, and the line in its own file it was thrown from. */
function testError({ details, file, line: declaredAt }) {
  const error = details?.error;
  const cause = error?.cause ?? error ?? 'failed';
  const message = oneLine(String(cause.message ?? cause));
  const thrownAt = file ? lineIn(String(cause.stack), file) : undefined;
  return { message, line: thrownAt ?? declaredAt };
}

/** How a test file's process ended, when it printed no error. */
function exitOf(error) {
  if (error?.signal) return `the file was killed by ${error.signal}`;
  return `the file exited with code ${error?.exitCode ?? 'unknown'}`;
}

/** Why a test file failed as a whole: the last error it printed, else how it exited. */
function fileError({ details, file }, stderr = '') {
  const printed = stderr.match(/^(?:Uncaught )?[\w$.]*(?:Error|Exception)\b[^\n:]*: .+$/gm);
  const message = printed?.at(-1) ?? exitOf(details?.error);
  return { message: oneLine(message), line: lineIn(stderr, file) };
}

/** Node 18 names the file of an ES module's test by its URL. */
const withPath = (data) =>
  data?.file?.startsWith('file:') ? { ...data, file: fileURLToPath(data.file) } : data;

const isSet = (directive) => directive !== undefined && directive !== false;

/** A test's outcome; a `todo` test may fail, and is not a failure. */
function stateOf(type, { skip, todo }) {
  if (isSet(skip) || isSet(todo)) return 'skipped';
  return type === 'test:fail' ? 'failed' : 'passed';
}

/** Failed in its own code or hook, not because a test in it did. */
const failedByItself = (state, { details }) =>
  state === 'failed' && details?.error?.failureType !== 'subtestsFailed';

/** Follows a run's events; `read` returns the lines each one prints. */
class Run {
  files = 0;
  /** Files started and not ended (Node 18 does not say when one ends). */
  running = new Set();
  /** Error output of each file, and what node says of it (an error after its tests ended). */
  stderr = new Map();
  /** The tests being reported, outermost first; node reports them in order. */
  open = [];

  read({ type, data: given }) {
    const data = withPath(given);
    if (type === 'test:stderr') this.keepStderr(data.file, data.message);
    else if (type === 'test:diagnostic') this.keepStderr(data.file, `${data.message}\n`);
    else if (type === 'test:start') this.start(data);
    else if (type === 'test:pass' || type === 'test:fail') return this.result(type, data);
    else if (isFileEntry(data)) return this.fileEvent(type, data);
    return [];
  }

  fileEvent(type, data) {
    const file = fileOf(data.file);
    if (type === 'test:enqueue') return [line({ e: 'run', files: ++this.files })];
    if (type === 'test:dequeue') {
      this.running.add(file);
      return [line({ e: 'file', file })];
    }
    return type === 'test:complete' ? this.endFile(file, data.details?.duration_ms) : [];
  }

  endFile(file, ms = 0) {
    return this.running.delete(file) ? [line({ e: 'file-end', file, ms })] : [];
  }

  keepStderr(file, message) {
    if (!file) return;
    const path = resolve(file);
    this.stderr.set(path, `${this.stderr.get(path) ?? ''}${message}`.slice(-STDERR_MAX));
  }

  start({ name, nesting }) {
    this.open.length = nesting;
    if (nesting > 0 && this.open[nesting - 1]) this.open[nesting - 1].parent = true;
    this.open[nesting] = { name, parent: false };
  }

  /** A suite, or a test that has subtests: they were reported before it. */
  isGroup({ nesting, details }) {
    return details?.type === 'suite' || Boolean(this.open[nesting]?.parent);
  }

  fullName({ name, nesting }) {
    const parents = this.open.slice(0, nesting).map((test) => test?.name);
    return [...parents, name].filter(Boolean).join(' > ');
  }

  /**
   * One result. A group counts just when it failed by itself (its hook or its
   * own code), not because something in it did.
   */
  result(type, data) {
    const state = stateOf(type, data);
    if (this.isGroup(data) && !failedByItself(state, data)) return [];
    const wholeFile = isFileEntry(data);
    const event = {
      e: 'test',
      file: fileOf(data.entryFile ?? data.file),
      name: wholeFile ? WHOLE_FILE : this.fullName(data),
      state,
      ms: data.details?.duration_ms ?? 0,
    };
    if (state !== 'failed') return [line(event)];
    const error = wholeFile ? fileError(data, this.stderr.get(data.file)) : testError(data);
    return [line({ ...event, error })];
  }

  end() {
    return [...this.running].flatMap((file) => this.endFile(file));
  }
}

export default async function* progressReporter(source) {
  const run = new Run();
  // Tests may print anything, another runner's summary included.
  yield line({ e: 'events-only' });
  for await (const event of source) {
    let lines = [];
    try {
      lines = run.read(event);
    } catch {
      // An event of a shape this node changed: a reporter that throws ends the
      // project's whole test run, and the readable output still tells it.
    }
    yield* lines;
  }
  yield* run.end();
}
