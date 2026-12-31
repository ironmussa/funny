/**
 * Claude Code prints notices on stderr as well as errors (#733). What it prints
 * is logged below error level; only a query that fails is logged as an error.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { ChildProcess } from 'node:child_process';

import type { Options } from '@anthropic-ai/claude-agent-sdk';

import { SDKClaudeProcess } from '../agents/sdk-claude.js';
import { setLogSink } from '../debug.js';

const TRUST_NOTICE =
  'Ignoring 3 permissions.allow entries from .claude/settings.json: this workspace has not been trusted';

interface LogLine {
  level: string;
  message: string;
  data?: object;
}

let lines: LogLine[] = [];
/** What the mocked CLI session does before it ends; a throw fails the query. */
let session: (options: Options) => Promise<void>;

mock.module('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ options }: { options: Options }) => {
    const messages = (async function* () {
      await session(options);
      yield* []; // no message: only the logs matter
    })();
    return Object.assign(messages, { close: () => {}, accountInfo: async () => ({}) });
  },
}));

/** Start a child through funny's own spawn wrapper; answers its exit code once stderr is read. */
async function runChild(options: Options, stderr: string, exitCode: number): Promise<number> {
  const script = `process.stderr.write(${JSON.stringify(`${stderr}\n`)}); process.exitCode = ${exitCode};`;
  const child = options.spawnClaudeCodeProcess!({
    command: process.execPath,
    args: ['-e', script],
    cwd: process.cwd(),
    env: { ...process.env },
    signal: new AbortController().signal,
  });
  if (!(child instanceof ChildProcess)) throw new Error('expected a Node child process');
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve); // after its stderr ended, unlike 'exit'
  });
}

async function run(): Promise<{ proc: SDKClaudeProcess; errors: Error[] }> {
  const proc = new SDKClaudeProcess({ prompt: 'hi', cwd: process.cwd() });
  const errors: Error[] = [];
  proc.on('error', (error: Error) => errors.push(error));
  await proc['runProcess']();
  return { proc, errors };
}

const linesOf = (message: string) => lines.filter((line) => line.message === message);
const errorLines = () => lines.filter((line) => line.level === 'error');

const savedBinary = process.env.CLAUDE_BINARY_PATH;

beforeEach(() => {
  lines = [];
  // Any existing executable: the mocked query never runs it.
  process.env.CLAUDE_BINARY_PATH = process.execPath;
  setLogSink((level, _namespace, message, data) => lines.push({ level, message, data }));
});

afterEach(() => {
  setLogSink(null);
  if (savedBinary === undefined) delete process.env.CLAUDE_BINARY_PATH;
  else process.env.CLAUDE_BINARY_PATH = savedBinary;
});

describe('the log level of what Claude Code prints on stderr', () => {
  test.each([TRUST_NOTICE, 'Error: something the CLI recovered from'])(
    'the child stderr line %p is logged as a warning, with its text',
    async (text) => {
      session = async (options) => {
        await runChild(options, text, 0);
      };
      const { errors } = await run();
      expect(linesOf('child stderr')).toEqual([
        { level: 'warn', message: 'child stderr', data: { data: text } },
      ]);
      expect(errorLines()).toEqual([]);
      expect(errors).toEqual([]);
    },
  );

  test("the SDK's stderr callback logs a warning and keeps the text for a failed query", async () => {
    session = async (options) => options.stderr!(`${TRUST_NOTICE}\n`);
    const { proc } = await run();
    expect(linesOf('process stderr')).toEqual([
      { level: 'warn', message: 'process stderr', data: { output: TRUST_NOTICE } },
    ]);
    expect(proc['stderrBuffer']).toEqual([TRUST_NOTICE]);
  });

  test('a non-zero exit is still logged as an error and emitted', async () => {
    session = async (options) => {
      const code = await runChild(options, 'fatal: broken', 1);
      throw new Error(`Claude Code process exited with code ${code}`);
    };
    const { errors } = await run();
    expect(errorLines().map((line) => line.message)).toEqual(['Query error']);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('Claude Code process exited with code 1');
    expect(errors[0].message).toContain('fatal: broken');
  });

  test('a run the user stopped logs no error', async () => {
    const proc = new SDKClaudeProcess({ prompt: 'hi', cwd: process.cwd() });
    const errors: Error[] = [];
    proc.on('error', (error: Error) => errors.push(error));
    session = async (options) => {
      await runChild(options, TRUST_NOTICE, 0);
      await proc.kill();
      throw new Error('Claude Code process aborted by user');
    };
    await proc['runProcess']();
    expect(linesOf('child stderr')).toHaveLength(1);
    expect(errorLines()).toEqual([]);
    expect(errors).toEqual([]);
  });
});
