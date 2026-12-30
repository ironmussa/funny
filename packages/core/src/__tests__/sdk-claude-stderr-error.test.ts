/**
 * A Claude Code that prints why it fails and exits must have that reason in the
 * thread's error (#885). The real SDK runs here, on a script that stands for
 * Claude Code: the SDK reads the child's stderr only when it spawns the child
 * itself, which funny's own spawn function replaces, and a mocked `query()`
 * hides that.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SDKClaudeProcess } from '../agents/sdk-claude.js';
import type { ClaudeProcessOptions } from '../agents/types.js';

const EXITED = 'Claude Code process exited with code 1';

let dir: string;
const savedBinary = process.env.CLAUDE_BINARY_PATH;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sdk-claude-stderr-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  if (savedBinary === undefined) delete process.env.CLAUDE_BINARY_PATH;
  else process.env.CLAUDE_BINARY_PATH = savedBinary;
});

/** The errors a start emits when Claude Code is this shell script. */
async function errorsOf(
  script: string,
  options: Partial<ClaudeProcessOptions> = {},
): Promise<string[]> {
  const path = join(dir, 'claude');
  writeFileSync(
    path,
    `#!/bin/sh\nif [ "$1" = --version ]; then echo "99.0.0 (Claude Code)"; exit; fi\n${script}\n`,
  );
  chmodSync(path, 0o755);
  process.env.CLAUDE_BINARY_PATH = path;
  const proc = new SDKClaudeProcess({ prompt: 'hi', cwd: dir, ...options });
  const errors: string[] = [];
  proc.on('error', (error: Error) => errors.push(error.message));
  await new Promise<void>((resolve) => {
    proc.on('exit', () => resolve());
    proc.start();
  });
  return errors;
}

describe.skipIf(process.platform === 'win32')('the error of a Claude Code that fails', () => {
  test.each(['Error: the real reason is here', 'fatal: broken'])(
    'has what it printed on stderr (%p) and how it ended',
    async (reason) => {
      const errors = await errorsOf(`echo "${reason}" >&2; exit 1`);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain(reason);
      expect(errors[0]).toContain(EXITED);
    },
  );

  test('shows only the end of a long stderr', async () => {
    const errors = await errorsOf(
      `echo "the first line" >&2; printf '%05000d\\n' 0 >&2; echo "fatal: broken" >&2; exit 1`,
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('fatal: broken');
    expect(errors[0]).toContain(EXITED);
    expect(errors[0]).not.toContain('the first line');
    // The line the limit falls in is left out whole.
    expect(errors[0]).not.toContain('000');
  });

  test('shows the end of a stderr that is one long line', async () => {
    const errors = await errorsOf(`printf '%05000d fatal: broken' 0 >&2; exit 1`);
    expect(errors[0]).toContain('fatal: broken');
    expect(errors[0].length).toBeLessThan(2_200);
  });

  test('keeps a line whole when it was printed in pieces', async () => {
    const errors = await errorsOf(
      `printf 'fatal: ' >&2; sleep 0.05; echo "in two pieces" >&2; exit 1`,
    );
    expect(errors[0]).toContain('fatal: in two pieces');
  });

  test('waits for a stderr that ends after the process did', async () => {
    const errors = await errorsOf(
      `(sleep 0.2; echo "fatal: printed late" >&2) </dev/null >/dev/null & exit 1`,
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('fatal: printed late');
  });

  test('does not wait for a process it left with its stderr open', async () => {
    const startedAt = performance.now();
    const errors = await errorsOf(
      `echo "fatal: broken" >&2; sleep 4 </dev/null >/dev/null & exit 1`,
    );
    expect(performance.now() - startedAt).toBeLessThan(3_500);
    expect(errors[0]).toContain('fatal: broken');
  });

  test('is worded as before when it printed nothing', async () => {
    expect(await errorsOf('exit 1')).toEqual([`Error: ${EXITED}`]);
  });

  // The caller owns that process and its stderr: funny never reads it.
  test("is the generic one for a caller's spawn function", async () => {
    const errors = await errorsOf('echo "fatal: broken" >&2; exit 1', {
      spawnClaudeCodeProcess: ({ command, args, cwd, env }) =>
        spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] }),
    });
    expect(errors).toEqual([`Error: ${EXITED}`]);
  });
});
