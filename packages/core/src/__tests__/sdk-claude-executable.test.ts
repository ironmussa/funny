/**
 * A Claude start resolves its executable before `query()` (openspec
 * `claude-cli-from-host`): a missing or too-old one fails the start with a
 * typed error the thread shows, and nothing is spawned.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Options } from '@anthropic-ai/claude-agent-sdk';

import { claudeCodeRefusalOf, resetClaudeExecutableCache } from '../agents/claude-executable.js';

let queries: Options[] = [];

mock.module('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ options }: { options: Options }) => {
    queries.push(options);
    throw new Error('stop after options');
  },
}));

let dir: string;
const saved = process.env.CLAUDE_BINARY_PATH;

/** A script that answers `--version` like Claude Code does. */
function fakeClaude(version: string): string {
  const path = join(dir, 'claude');
  writeFileSync(path, `#!/bin/sh\necho "${version} (Claude Code)"\n`);
  chmodSync(path, 0o755);
  return path;
}

async function startError(options: { readOnly?: boolean; cwd?: string }): Promise<Error> {
  const { SDKClaudeProcess } = await import('../agents/sdk-claude.js');
  const proc = new SDKClaudeProcess({ prompt: 'hi', cwd: dir, ...options });
  return new Promise<Error>((resolve) => {
    proc.on('error', resolve);
    proc.start();
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sdk-claude-exe-'));
  queries = [];
  resetClaudeExecutableCache();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  if (saved === undefined) delete process.env.CLAUDE_BINARY_PATH;
  else process.env.CLAUDE_BINARY_PATH = saved;
});

describe('a Claude start and its executable', () => {
  test('no executable: the start fails with the missing error and never spawns', async () => {
    process.env.CLAUDE_BINARY_PATH = join(dir, 'nowhere', 'claude');
    const error = await startError({});
    expect(claudeCodeRefusalOf(error)).toBe('claude-code-missing');
    expect(error.message).toContain(join(dir, 'nowhere', 'claude'));
    expect(queries).toEqual([]);
  });

  test.skipIf(process.platform === 'win32')(
    'a read-only start on an old executable is refused; an ordinary one runs it',
    async () => {
      const path = fakeClaude('1.0.0');
      process.env.CLAUDE_BINARY_PATH = path;

      const refused = await startError({ readOnly: true });
      expect(claudeCodeRefusalOf(refused)).toBe('claude-code-too-old-for-read-only');
      expect(refused.message).toContain('1.0.0');
      expect(queries).toEqual([]);

      const ordinary = await startError({});
      expect(claudeCodeRefusalOf(ordinary)).toBeNull();
      expect(queries).toHaveLength(1);
      expect(queries[0].pathToClaudeCodeExecutable).toBe(path);
    },
  );

  test('a missing working directory is named, not reported as a broken executable', async () => {
    const cwd = join(dir, 'removed-worktree');
    const error = await startError({ cwd });
    expect(error.message).toContain('working directory does not exist');
    expect(error.message).toContain(cwd);
    expect(queries).toEqual([]);
  });
});
