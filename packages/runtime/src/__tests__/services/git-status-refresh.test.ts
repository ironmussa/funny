/**
 * A status refresh against a real folder (#848): it waits for a scan of its
 * own, and leaves the last one to whoever reads the folder meanwhile. The git
 * CLI scans, held on a named pipe it reads its ignore rules from, so the test
 * decides when a scan ends.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  deriveGitSyncState,
  getDiffSummary,
  getStatusSummary,
  invalidateCheckout,
} from '@funny/core/git';

import { emitGitStatusForThread } from '../../utils/git-status-helpers.js';
import { createHandlerContext } from '../helpers/builders-handlers.js';

let root = '';
let cwd = '';
let pipe = '';
let pipeOpen: number | null = null;

const git = (...args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore' });

/** From now on a scan waits: git opens the pipe, and nobody has its other end. */
function holdScans(): void {
  execFileSync('mkfifo', [pipe]);
  git('config', 'core.excludesFile', pipe);
}

/** Gives the pipe its other end, so git reads no rules from it and goes on. */
function releaseScans(): void {
  pipeOpen ??= openSync(pipe, 'r+');
}

describe.skipIf(process.platform === 'win32')('a status refresh', () => {
  beforeEach(() => {
    process.env.FUNNY_DISABLE_NATIVE_GIT = '1';
    root = realpathSync(mkdtempSync(join(tmpdir(), 'funny-status-refresh-')));
    cwd = join(root, 'repo');
    pipe = join(root, 'ignore-rules');
    execFileSync('git', ['init', '-q', '-b', 'main', cwd]);
    git('config', 'user.name', 'T');
    git('config', 'user.email', 't@example.com');
    git('commit', '-q', '--allow-empty', '-m', 'init');
    invalidateCheckout(cwd);
  });

  afterEach(() => {
    if (pipeOpen !== null) closeSync(pipeOpen);
    pipeOpen = null;
    invalidateCheckout(cwd);
    delete process.env.FUNNY_DISABLE_NATIVE_GIT;
    rmSync(root, { recursive: true, force: true });
  });

  test('leaves the last list to a reader until its own scan ends, then tells it', async () => {
    const listed = async () => {
      const told: string[][] = [];
      const result = await getDiffSummary(cwd, {
        onChanged: (next) => told.push(next.files.map((file) => file.path)),
      });
      return { files: result._unsafeUnwrap().files.map((file) => file.path), told };
    };
    expect((await listed()).files).toEqual([]);

    const emitted: { type: string; data: { statuses: { dirtyFileCount: number }[] } }[] = [];
    const asked = Promise.withResolvers<void>();
    const ctx = createHandlerContext({
      getThread: async () => ({ id: 't-1', projectId: 'p-1', userId: 'u-1', mode: 'local' }),
      getProject: async () => ({ id: 'p-1', path: cwd }),
      getGitStatusSummary: (...args) => {
        const summary = getStatusSummary(...args);
        asked.resolve();
        return summary;
      },
      deriveGitSyncState,
      emitToUser: (_userId, event) => emitted.push(event),
    });

    // An agent's edit, and the refresh it causes.
    writeFileSync(join(cwd, 'edited.txt'), 'one\n');
    holdScans();
    const refreshed = emitGitStatusForThread({ threadId: 't-1', userId: 'u-1', cwd }, ctx);
    await asked.promise;
    const read = await Promise.race([listed(), Bun.sleep(2_000).then(() => 'waited')]);
    const before = structuredClone({ read, emitted });
    releaseScans();
    await refreshed;

    expect(before).toEqual({ read: { files: [], told: [] }, emitted: [] });
    expect(emitted).toMatchObject([
      { type: 'git:status', data: { statuses: [{ dirtyFileCount: 1 }] } },
    ]);
    expect(read).toEqual({ files: [], told: [['edited.txt']] });
    expect((await listed()).files).toEqual(['edited.txt']);
  });
});
