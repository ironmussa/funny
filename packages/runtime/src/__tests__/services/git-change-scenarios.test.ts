// Every way a checkout changes outside funny, and whether its owner is told
// (openspec `follow-open-checkout`). Real repositories, the native monitors and
// the real leases; only the outgoing events are observed. Skipped without the
// native module, so it never passes as a no-op.

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  spyOn,
  test,
} from 'bun:test';
import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  getCheckoutScan,
  getNativeGit,
  nativeCheckoutFilesMonitorCount,
  nativeRepositoryMonitorCount,
} from '@funny/core/git';
import { waitFor } from '@funny/test-kit';

import { MAX_WATCHED_CHECKOUTS } from '../../services/checkout-file-watches.js';
import { forgetThread, startWatching, stopWatching } from '../../services/git-watcher-service.js';
import {
  LEASE_MS,
  closeCheckout,
  openCheckout,
  sweepLeases,
} from '../../services/open-checkout-leases.js';
import { resetServices, setServices } from '../../services/service-registry.js';
import { threadEventBus } from '../../services/thread-event-bus.js';
import { wsBroker } from '../../services/ws-broker.js';
import { buildThreadRecord, createServiceProviderFake } from '../helpers/builders.js';

setDefaultTimeout(20_000);

const native = getNativeGit();
const TMP = realpathSync(mkdtempSync(join(tmpdir(), 'funny-git-scenarios-')));
const MAIN = join(TMP, 'repo');
const PROJECT = 'p-scenarios';
const VIEWER = 'viewer-1';

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The native module counts for the whole process, and a worker runs several
// files in one: what an earlier file left open is not this file's.
let monitorsBefore = 0;
let fileMonitorsBefore = 0;

/**
 * The files monitors still running once the closed ones ended. `close()` only
 * tells a monitor's thread to stop, and it is counted until it did; one that
 * was never closed is still counted at the deadline.
 */
async function fileMonitorsLeft(): Promise<number> {
  const deadline = Date.now() + 5_000;
  while (nativeCheckoutFilesMonitorCount() !== fileMonitorsBefore && Date.now() < deadline)
    await wait(10);
  return nativeCheckoutFilesMonitorCount();
}

let worktrees = 0;
/** A thread on its own worktree, so no test waits for another's throttle. */
function newThread(): { threadId: string; cwd: string } {
  const threadId = `t${++worktrees}`;
  const cwd = join(TMP, threadId);
  git(MAIN, 'worktree', 'add', '-q', '-b', threadId, cwd);
  return { threadId, cwd };
}

// A new monitor reports once on its own, and the first report always tells the
// thread, since there is no earlier state to compare with. On a busy machine it
// comes late, so what a test counts starts after it.
const followed = new Set<string>();
const toldOnce = new Set<string>();
const noteTold = (event: { threadId: string }) => toldOnce.add(event.threadId);
const watchesSettled = () =>
  waitFor(() => expect([...followed].filter((id) => !toldOnce.has(id))).toEqual([]), 10_000);

const open = ({ threadId, cwd }: { threadId: string; cwd: string }, viewer = VIEWER) => {
  followed.add(threadId);
  return openCheckout(
    { projectId: PROJECT, projectPath: MAIN, threadId, userId: 'u1', worktreePath: cwd },
    viewer,
  );
};

const runAgent = ({ threadId, cwd }: { threadId: string; cwd: string }) => {
  followed.add(threadId);
  return startWatching(PROJECT, MAIN, threadId, 'u1', cwd);
};

/** What the runner says while `action` runs and settles. */
async function toldDuring(action: () => void) {
  await watchesSettled();
  await wait(700); // a report on its way is not the action's
  const statusOf = new Set<string>();
  const listener = (event: { threadId: string }) => statusOf.add(event.threadId);
  threadEventBus.on('git:changed', listener);
  const emit = spyOn(wsBroker, 'emitToUser').mockImplementation(() => {});
  try {
    action();
    await wait(1200);
    return {
      /** Threads whose git status is computed and sent again. */
      statusOf: [...statusOf],
      /** Events saying a ref of the project moved. */
      history: emit.mock.calls.filter(([, event]) => event.type === 'git:refs-updated').length,
    };
  } finally {
    threadEventBus.off('git:changed', listener);
    emit.mockRestore();
  }
}

describe.skipIf(!native?.monitorCheckoutFiles)('changes made outside funny', () => {
  beforeAll(() => {
    threadEventBus.on('git:changed', noteTold);
    monitorsBefore = nativeRepositoryMonitorCount();
    fileMonitorsBefore = nativeCheckoutFilesMonitorCount();
    mkdirSync(MAIN);
    git(MAIN, 'init', '-b', 'master');
    git(MAIN, 'config', 'user.email', 'test@test.com');
    git(MAIN, 'config', 'user.name', 'Test');
    writeFileSync(join(MAIN, '.gitignore'), '*.log\n');
    writeFileSync(join(MAIN, 'a.txt'), 'a');
    git(MAIN, 'add', '.');
    git(MAIN, 'commit', '-m', 'init');
    resetServices();
    setServices(
      createServiceProviderFake({
        threads: { getThread: async () => buildThreadRecord({ baseBranch: 'master' }) },
      }),
    );
  });

  afterEach(async () => {
    followed.clear();
    sweepLeases(Date.now() + LEASE_MS + 1);
    for (let i = 1; i <= worktrees; i++) forgetThread(PROJECT, `t${i}`);
    expect(nativeRepositoryMonitorCount()).toBe(monitorsBefore);
    expect(await fileMonitorsLeft()).toBe(fileMonitorsBefore);
  });

  afterAll(() => {
    threadEventBus.off('git:changed', noteTold);
    resetServices();
    rmSync(TMP, { recursive: true, force: true });
  });

  test.each([
    ['commit', (cwd: string) => git(cwd, 'commit', '--allow-empty', '-m', 'x')],
    ['branch', (cwd: string) => git(cwd, 'branch', 'made-outside')],
    ['tag', (cwd: string) => git(cwd, 'tag', 'v1')],
    [
      'stash',
      (cwd: string) => {
        writeFileSync(join(cwd, 'a.txt'), 'to stash');
        git(cwd, 'stash');
      },
    ],
  ])('an external %s reaches a user with an idle thread open', async (_name, act) => {
    const thread = newThread();
    await open(thread);
    expect((await toldDuring(() => act(thread.cwd))).history).toBeGreaterThan(0);
  });

  test('a burst of commits is told once', async () => {
    const thread = newThread();
    await open(thread);
    const told = await toldDuring(() => {
      for (let i = 0; i < 5; i++) git(thread.cwd, 'commit', '--allow-empty', '-m', `burst ${i}`);
    });
    expect(told).toEqual({ statusOf: [thread.threadId], history: 1 });
  });

  test('a commit is in the next status of the project folder', async () => {
    const thread = newThread();
    await open(thread);
    writeFileSync(join(MAIN, 'committed.txt'), 'x');
    git(MAIN, 'add', 'committed.txt');
    const files = async () => (await getCheckoutScan(MAIN))._unsafeUnwrap().files.length;
    await toldDuring(() => {});
    expect(await files()).toBe(1);
    await toldDuring(() => git(MAIN, 'commit', '-m', 'on master'));
    expect(await files()).toBe(0);
  });

  test('git add on a thread whose agent runs', async () => {
    const thread = newThread();
    await runAgent(thread);
    const told = await toldDuring(() => {
      writeFileSync(join(thread.cwd, 'a.txt'), 'staged');
      git(thread.cwd, 'add', 'a.txt');
    });
    expect(told.statusOf).toEqual([thread.threadId]);
  });

  test('git add on an idle thread, still open after its agent ended', async () => {
    const thread = newThread();
    await runAgent(thread);
    await open(thread);
    stopWatching(PROJECT, thread.threadId);
    // Edited before anything is observed, so only the staging is.
    writeFileSync(join(thread.cwd, 'a.txt'), 'staged');
    await wait(1500);
    expect((await toldDuring(() => git(thread.cwd, 'add', 'a.txt'))).statusOf).toEqual([
      thread.threadId,
    ]);
  });

  test.each([
    ['whose agent runs', true],
    ['that is idle', false],
  ])('an edit nobody staged, on an open thread %s', async (_name, agentRuns) => {
    const thread = newThread();
    if (agentRuns) await runAgent(thread);
    expect(await open(thread)).toEqual({ followed: true, files: true });
    const told = await toldDuring(() => writeFileSync(join(thread.cwd, 'a.txt'), 'edited'));
    expect(told).toEqual({ statusOf: [thread.threadId], history: 0 });
  });

  test('an ignored file is not told, nor an edit in a thread nobody has open', async () => {
    const [shown, hidden] = [newThread(), newThread()];
    await open(shown);
    await runAgent(hidden);
    const told = await toldDuring(() => {
      writeFileSync(join(shown.cwd, 'debug.log'), 'x');
      writeFileSync(join(hidden.cwd, 'a.txt'), 'edited');
    });
    expect(told).toEqual({ statusOf: [], history: 0 });
  });

  test('constant writes are told, but not each one', async () => {
    const thread = newThread();
    await open(thread);
    await watchesSettled();
    let told = 0;
    const listener = () => (told += 1);
    threadEventBus.on('git:changed', listener);
    // By the clock, not by a number of writes: a slow machine would write past
    // the 3 s between two reports, and a second one would be right.
    const end = Date.now() + 2_000;
    for (let i = 0; Date.now() < end; i++) {
      writeFileSync(join(thread.cwd, 'a.txt'), `write ${i}`);
      await wait(100);
    }
    threadEventBus.off('git:changed', listener);
    expect(told).toBe(1);
  });

  test('a thread open in two tabs is followed until both are closed', async () => {
    const thread = newThread();
    await open(thread, 'tab-1');
    await open(thread, 'tab-2');
    closeCheckout(thread.threadId, 'tab-1');
    expect(nativeRepositoryMonitorCount()).toBe(monitorsBefore + 2); // the project and the worktree
    closeCheckout(thread.threadId, 'tab-2');
    expect(nativeRepositoryMonitorCount()).toBe(monitorsBefore);
  });

  test('a lease nobody renews ends, a renewed one does not', async () => {
    const thread = newThread();
    await open(thread);
    sweepLeases(Date.now() + LEASE_MS - 1_000);
    expect(nativeRepositoryMonitorCount()).toBe(monitorsBefore + 2);
    sweepLeases(Date.now() + LEASE_MS + 1);
    expect(nativeRepositoryMonitorCount()).toBe(monitorsBefore);
  });

  test('over the limit of checkouts, one more keeps its git state followed', async () => {
    for (let i = 0; i < MAX_WATCHED_CHECKOUTS; i++)
      expect((await open(newThread())).files).toBe(true);
    const extra = newThread();
    expect(await open(extra)).toEqual({ followed: true, files: false });
    const told = await toldDuring(() => {
      writeFileSync(join(extra.cwd, 'a.txt'), 'staged');
      git(extra.cwd, 'add', 'a.txt');
    });
    expect(told.statusOf).toEqual([extra.threadId]);
  });

  test('without the native module the caller is told nothing is followed', async () => {
    const { monitorRepository, monitorRepositoryAsync } = native!;
    try {
      native!.monitorRepository = undefined;
      native!.monitorRepositoryAsync = undefined;
      expect(await open(newThread())).toEqual({ followed: false, files: false });
      expect(nativeCheckoutFilesMonitorCount()).toBe(fileMonitorsBefore);
    } finally {
      native!.monitorRepository = monitorRepository;
      native!.monitorRepositoryAsync = monitorRepositoryAsync;
    }
  });
});
