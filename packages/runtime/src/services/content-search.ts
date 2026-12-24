import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createInterface } from 'node:readline';

import { gitRead } from '@funny/core/git';
import { parseStoredJson } from '@funny/shared/json-validation';
import { buildChildEnv } from '@funny/shared/lib/child-env';
import { z } from 'zod';

import { log } from '../lib/logger.js';
import { HEAVY_IGNORED_DIRS } from '../utils/git-files.js';
import type {
  ProjectTextFileResult,
  ProjectTextLineMatch,
  ProjectTextSearchOptions,
  ProjectTextSearchResult,
} from './project-search-provider.js';

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_REPLY_BYTES = 8 * 1_048_576;
const MAX_ERROR_CHARS = 2_000;
/** Windows allows 32 KB for a whole command line. */
const MAX_IGNORED_PATHS_CHARS = 16_000;

/** A program with ripgrep's flags and `--json` output. */
export interface SearchEngine {
  name: string;
  path: string;
  timeoutMs?: number;
}

export interface ContentSearch {
  /** The engine that answered the last search. */
  readonly engine: string | null;
  search(options: ProjectTextSearchOptions): Promise<ProjectTextSearchResult>;
  dispose(): void;
}

export class NoSearchEngineError extends Error {
  constructor() {
    super('Text search needs bgrep or ripgrep (rg) installed on the runner');
    this.name = 'NoSearchEngineError';
  }
}

/** The engines this machine has, preferred first: bgrep, then ripgrep. */
export function installedSearchEngines(path = process.env.PATH ?? ''): SearchEngine[] {
  // A runner started by a desktop launcher or a service manager has a short PATH.
  const PATH = [path, join(homedir(), '.local', 'bin'), '/usr/local/bin', '/opt/homebrew/bin'].join(
    delimiter,
  );
  const bgrep = Bun.which('bgrep', { PATH });
  const ripgrep = Bun.which('rg', { PATH });
  return [
    // Less time than the default, so a hung bgrep leaves ripgrep a chance to answer.
    ...(bgrep ? [{ name: 'bgrep', path: bgrep, timeoutMs: 5_000 }] : []),
    ...(ripgrep ? [{ name: 'rg', path: ripgrep }] : []),
  ];
}

/**
 * Content search without an index: each query runs a ripgrep-compatible program
 * that reads the files then. When one is missing, crashes, hangs or answers
 * nonsense, the next one gets the same query.
 */
export class ProcessContentSearch implements ContentSearch {
  engine: string | null = null;
  private readonly controller = new AbortController();

  constructor(
    private readonly cwd: string,
    private readonly engines: () => SearchEngine[] = installedSearchEngines,
  ) {}

  async search(options: ProjectTextSearchOptions): Promise<ProjectTextSearchResult> {
    const { signal } = this.controller;
    signal.throwIfAborted();
    const startedAt = performance.now();
    const args = [...queryArgs(options), ...(await ignoredPathArgs(this.cwd, options))];
    const limit = Math.max(1, Math.min(10_000, options.maxResults ?? 1_000));

    let failure: { engine: string; cause: unknown } | undefined;
    for (const engine of this.engines()) {
      try {
        const { files, total, complete } = await runEngine(engine, this.cwd, args, limit, signal);
        if (failure) {
          log.warn('content search engine failed, another one answered', {
            namespace: 'content-search',
            engine: failure.engine,
            answeredBy: engine.name,
            error: String(failure.cause),
          });
        }
        this.engine = engine.name;
        return {
          // Engines search in parallel, so files arrive in a different order each time.
          files: [...files.values()].sort((a, b) => (a.path < b.path ? -1 : 1)),
          totalMatches: Math.min(total, limit),
          truncated: !complete,
          durationMs: performance.now() - startedAt,
        };
      } catch (cause) {
        signal.throwIfAborted();
        failure = { engine: engine.name, cause };
      }
    }
    throw failure?.cause ?? new NoSearchEngineError();
  }

  dispose(): void {
    this.controller.abort();
  }
}

interface EngineAnswer {
  files: Map<string, ProjectTextFileResult>;
  total: number;
  complete: boolean;
}

async function runEngine(
  engine: SearchEngine,
  cwd: string,
  args: string[],
  limit: number,
  disposed: AbortSignal,
): Promise<EngineAnswer> {
  const timeout = AbortSignal.timeout(engine.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = AbortSignal.any([disposed, timeout]);
  signal.throwIfAborted();
  const running = startEngine(engine, cwd, args, signal);
  let answer: EngineAnswer;
  try {
    answer = await collectMatches(running, limit);
  } catch (cause) {
    running.stop();
    throw cause;
  }
  if (!answer.complete) running.stop();
  const { code, reason } = await running.exit;
  signal.throwIfAborted();
  if (answer.complete && !hasAnswered(code, answer.total)) throw new Error(reason);
  return answer;
}

/**
 * 0 with matches, 1 without, 2 on an error, which may follow matches (one
 * unreadable file): those are kept. Anything else is a crash.
 */
function hasAnswered(code: number | null, total: number): boolean {
  return code === 0 || code === 1 || (code === 2 && total > 0);
}

interface RunningEngine {
  lines: AsyncIterable<string>;
  /** Whether it wrote more than the runtime reads; it is then stopped. */
  overflowed(): boolean;
  stop(): void;
  exit: Promise<{ code: number | null; reason: string }>;
}

function startEngine(
  engine: SearchEngine,
  cwd: string,
  args: string[],
  signal: AbortSignal,
): RunningEngine {
  const child = spawn(engine.path, args, {
    cwd,
    // bgrep can keep an index of its own when the user's shell asks for it.
    env: buildChildEnv({ BGREP_NO_CACHE: '1' }),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    signal,
    killSignal: 'SIGKILL',
  });
  const stop = () => void child.kill('SIGKILL');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(0, MAX_ERROR_CHARS);
  });
  // Bounds one endless line too, which a reader of lines would never get to see.
  let bytes = 0;
  const overflowed = () => bytes > MAX_REPLY_BYTES;
  child.stdout.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    if (overflowed()) stop();
  });
  const lines = createInterface({ input: child.stdout });
  const exit: RunningEngine['exit'] = new Promise((resolve, reject) => {
    child.once('error', (cause) => {
      // A program that does not start leaves its output open: its reader would wait forever.
      lines.close();
      reject(cause);
    });
    child.once('close', (code) => {
      resolve({ code, reason: `exit ${code ?? child.signalCode}: ${stderr.trim()}` });
    });
  });
  // Awaited after the output; a spawn failure must not be reported as unhandled before that.
  exit.catch(() => undefined);
  return { lines, overflowed, stop, exit };
}

/** Reads matches up to `limit`: the rest is not needed. */
async function collectMatches(running: RunningEngine, limit: number): Promise<EngineAnswer> {
  const files = new Map<string, ProjectTextFileResult>();
  let total = 0;
  for await (const line of running.lines) {
    if (running.overflowed()) break;
    if (!line.startsWith('{"type":"match"')) continue;
    total += 1;
    if (total > limit) break;
    const { path, match } = readMatch(line);
    const file = files.get(path) ?? { path, matches: [] };
    file.matches.push(match);
    files.set(path, file);
  }
  return { files, total, complete: total <= limit && !running.overflowed() };
}

function queryArgs(options: ProjectTextSearchOptions): string[] {
  const { query, regex, wholeWord, caseSensitive } = options;
  const sensitive = caseSensitive || query.toLocaleLowerCase() !== query;
  return [
    '--no-config',
    '--json',
    sensitive ? '--case-sensitive' : '--ignore-case',
    ...(regex ? [] : ['--fixed-strings']),
    ...(wholeWord ? ['--word-regexp'] : []),
    `--regexp=${query}`,
    ...splitGlobs(options.include).map((glob) => `--glob=${glob}`),
    ...splitGlobs(options.exclude).map((glob) => `--glob=!${glob.replace(/^!/, '')}`),
  ];
}

/**
 * Keeps ignored files out, then names the directory to search.
 *
 * An include glob wins over `.gitignore` in ripgrep, so `*.log` would also find
 * the ignored logs: what git ignores is excluded by name, after it. Outside Git
 * nothing is ignored, so the directories the file list skips are.
 */
async function ignoredPathArgs(cwd: string, options: ProjectTextSearchOptions): Promise<string[]> {
  const root = ['--', './'];
  const listed = await gitRead(
    options.include
      ? ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory']
      : ['rev-parse', '--git-dir'],
    { cwd, reject: false, timeout: DEFAULT_TIMEOUT_MS },
  );
  if (listed.exitCode !== 0) {
    return [...[...HEAVY_IGNORED_DIRS].map((name) => `--glob=!**/${name}/`), ...root];
  }
  if (!options.include) return root;

  const paths = listed.stdout.split('\0').filter(Boolean);
  // Directories first: they hold the most, when not every path fits.
  paths.sort((a, b) => Number(b.endsWith('/')) - Number(a.endsWith('/')));
  const args: string[] = [];
  let chars = 0;
  for (const path of paths) {
    const arg = `--glob=!/${path.replace(/[\\*?[\]{}]/g, '\\$&')}`;
    chars += arg.length;
    if (chars > MAX_IGNORED_PATHS_CHARS) break;
    args.push(arg);
  }
  return [...args, ...root];
}

/** ripgrep writes a path or a line that is not valid UTF-8 as base64 `bytes`. */
const dataSchema = z.union([z.object({ text: z.string() }), z.object({ bytes: z.base64() })]);
const offsetSchema = z.number().int().nonnegative();
const matchSchema = z.object({
  type: z.literal('match'),
  data: z.object({
    path: dataSchema,
    lines: dataSchema,
    line_number: z.number().int().positive(),
    submatches: z.array(z.object({ start: offsetSchema, end: offsetSchema })),
  }),
});

interface FoundLine {
  path: string;
  match: ProjectTextLineMatch;
}

function readMatch(line: string): FoundLine {
  const parsed = parseStoredJson(matchSchema, line);
  if (!parsed.ok) throw new Error('unexpected search output');
  const { path, lines, line_number, submatches } = parsed.value.data;
  const content = toBuffer(lines);
  // Offsets count the line's own bytes; the caller's count its UTF-8 text.
  const offset = (end: number) =>
    'text' in lines ? end : Buffer.byteLength(content.subarray(0, end).toString('utf8'));
  return {
    path: toBuffer(path).toString('utf8').replaceAll('\\', '/').replace(/^\.\//, ''),
    match: {
      line: line_number,
      text: content.toString('utf8').replace(/\r?\n$/, ''),
      ranges: submatches.map(({ start, end }) => ({ start: offset(start), end: offset(end) })),
    },
  };
}

function toBuffer(data: z.infer<typeof dataSchema>): Buffer {
  return 'text' in data ? Buffer.from(data.text) : Buffer.from(data.bytes, 'base64');
}

function splitGlobs(value?: string): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}
