/**
 * Every git route that writes, on both kinds of checkout, against a real
 * repository: what is read right after it is what git has (openspec
 * `git-repository-per-checkout`, task 4.4). A POST route that is in neither
 * table fails the last test, so a new one cannot be left out.
 */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getDiffSummary, getStatusSummary, invalidateCheckout } from '@funny/core/git';
import { Hono } from 'hono';
import { ok } from 'neverthrow';

let cwd = '';
let bare = '';
const thread = () => ({ id: 't1', projectId: 'p1', userId: 'u1', branch: 'main' });

const actualGitHelpers = await import('../../routes/git/helpers.js');
const actualRouteHelpers = await import('../../utils/route-helpers.js');
const actualThreadManager = await import('../../services/thread-manager.js');
const actualActivityTracker = await import('../../services/activity-tracker.js');
const actualRunnerControl = await import('../../services/agent-runner-control.js');
const actualRegistry = await import('../../services/service-registry.js');
const actualCommitHooks = await import('../../services/commit-hooks.js');

mock.module('../../routes/git/helpers.js', () => ({
  ...actualGitHelpers,
  requireProjectCwd: async () => ok(cwd),
  hooksDirOf: async () => cwd,
}));
mock.module('../../utils/route-helpers.js', () => ({
  ...actualRouteHelpers,
  requireThreadCwd: async () => ok(cwd),
  requireThread: async () => ok(thread()),
}));
mock.module('../../services/thread-manager.js', () => ({
  ...actualThreadManager,
  getThread: async () => thread(),
}));
mock.module('../../services/activity-tracker.js', () => ({
  ...actualActivityTracker,
  recordActivity: vi.fn(async () => undefined),
}));
mock.module('../../services/agent-runner-control.js', () => ({
  ...actualRunnerControl,
  isAgentRunning: () => false,
  isAgentStarting: () => false,
}));
mock.module('../../services/service-registry.js', () => ({
  ...actualRegistry,
  getServices: () => ({
    profile: { getGitIdentity: async () => null, getGithubToken: async () => null },
  }),
}));
mock.module('../../services/commit-hooks.js', () => ({
  ...actualCommitHooks,
  planCommitHooks: async () => ({ commands: [{ command: 'echo formatted > a.txt' }] }),
}));
// The real one starts its daemon when it is loaded.
mock.module('../../services/pty-manager.js', () => ({ killPtysUnderPath: () => 0 }));

const { stageRoutes } = await import('../../routes/git/stage.js');
const { stashRoutes } = await import('../../routes/git/stash.js');
const { commitRoutes } = await import('../../routes/git/commit.js');
const { remoteRoutes } = await import('../../routes/git/remote.js');
const { workflowRoutes } = await import('../../routes/git/workflow.js');
const { undoRoutes } = await import('../../routes/git/undo.js');
const { saveUndoSnapshot } = await import('../../services/git-undo.js');
const ROUTES = [stageRoutes, stashRoutes, commitRoutes, remoteRoutes, workflowRoutes, undoRoutes];

const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const write = (file: string, text: string) => writeFileSync(join(cwd, file), text);

function commit(file: string): string {
  write(file, `${file}\n`);
  git('add', file);
  git('commit', '-qm', file);
  return git('rev-parse', 'HEAD');
}

/** A commit on another branch, which origin's main or a pick can bring. */
function commitElsewhere(): string {
  git('checkout', '-qb', 'other');
  const hash = commit('other.txt');
  git('checkout', '-q', 'main');
  return hash;
}

const edit = () => write('a.txt', 'edited\n');
const editStaged = () => {
  edit();
  git('add', 'a.txt');
};
const conflict = () => {
  write('a.txt', '<<<<<<< ours\nmine\n=======\ntheirs\n>>>>>>> other\n');
};

interface Write {
  /** Puts the repository in the state the write needs; its answer goes into the body or path. */
  before?: () => string | void | Promise<string | void>;
  body?: (prepared: string) => object;
  path?: (prepared: string) => string;
  /** Nothing a status or a file list says is different after it. */
  sameAnswer?: true;
}

const WRITES: Record<string, Write> = {
  stage: { before: edit, body: () => ({ paths: ['a.txt'] }) },
  unstage: { before: editStaged, body: () => ({ paths: ['a.txt'] }) },
  'stage-patch': {
    before: () => (edit(), `${git('diff')}\n`),
    body: (patch) => ({ patch }),
  },
  'unstage-patch': {
    before: () => (editStaged(), `${git('diff', '--cached')}\n`),
    body: (patch) => ({ patch }),
  },
  revert: { before: edit, body: () => ({ paths: ['a.txt'] }) },
  'checkout-commit': { before: () => git('rev-parse', 'HEAD^'), body: (hash) => ({ hash }) },
  'revert-commit': { before: () => git('rev-parse', 'HEAD'), body: (hash) => ({ hash }) },
  'reset-hard': { before: () => git('rev-parse', 'HEAD^'), body: (hash) => ({ hash }) },
  'reset-soft': {},
  'cherry-pick': { before: commitElsewhere, body: (hash) => ({ hash }) },
  'create-branch': {
    before: () => git('rev-parse', 'HEAD^'),
    body: (startPoint) => ({ name: 'made', startPoint }),
  },
  'conflict/resolve': {
    before: conflict,
    body: () => ({ filePath: 'a.txt', blockIndex: 0, resolution: 'ours' }),
  },
  stash: { before: edit, body: () => ({}) },
  'stash/pop': { before: () => (edit(), void git('stash')) },
  'stash/drop/:stashIndex': {
    before: () => (edit(), void git('stash')),
    path: () => 'stash/drop/0',
    sameAnswer: true,
  },
  commit: { before: editStaged, body: () => ({ message: 'edit' }) },
  gitignore: { before: () => write('new.log', 'x\n'), body: () => ({ pattern: '*.log' }) },
  'run-hook-command': { body: () => ({ hookIndex: 0 }) },
  push: { before: () => (commit('c.txt'), undefined) },
  'push-branch': { before: () => (commit('c.txt'), undefined), body: () => ({ branch: 'main' }) },
  pull: {
    before: () => {
      git('push', '-q', 'origin', `${commitElsewhere()}:main`);
      git('fetch', '-q');
    },
    body: () => ({}),
  },
  fetch: {
    before: () => {
      // Pushed by somebody else: this repository does not know yet.
      const hash = commitElsewhere();
      git('push', '-q', bare, `${hash}:main`);
    },
  },
  'merge-current-into': {
    before: () => void git('branch', 'behind', 'HEAD^'),
    body: () => ({ targetBranch: 'behind' }),
  },
  'rebase-current-onto': {
    before: () => void commitElsewhere(),
    body: () => ({ targetBranch: 'other' }),
  },
  'undo/:activityId': {
    before: async () => {
      edit();
      const saved = await saveUndoSnapshot({
        cwd,
        activityId: 'snapshot-1',
        kind: 'worktree',
      });
      expect(saved.isOk()).toBe(true);
      git('checkout', '--', 'a.txt');
    },
    path: () => 'undo/snapshot-1',
  },
};

/** The routes that write nothing here, and the ones another test covers. */
const LEFT_OUT: Record<string, string> = {
  'generate-commit-message': 'only reads',
  remote: 'names a remote: no commit or file moves',
  publish: 'needs GitHub',
  pr: 'needs GitHub',
  workflow: 'runs in the background and tells its end with an event',
  merge: 'the merge of a worktree thread: git-service-merge-cleanup.test.ts',
};

/** What the views read of the folder. */
async function readBack() {
  const [status, files] = await Promise.all([getStatusSummary(cwd, 'base'), getDiffSummary(cwd)]);
  return { status: status._unsafeUnwrap(), files: files._unsafeUnwrap().files };
}

beforeEach(() => {
  cwd = realpathSync(mkdtempSync(join(tmpdir(), 'funny-git-writes-')));
  bare = mkdtempSync(join(tmpdir(), 'funny-git-writes-origin-'));
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'T');
  git('config', 'user.email', 't@example.com');
  git('config', 'core.autocrlf', 'false');
  commit('a.txt');
  git('branch', 'base');
  commit('b.txt');
  git('remote', 'add', 'origin', bare);
  git('push', '-qu', 'origin', 'main');
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
  rmSync(bare, { recursive: true, force: true });
});

describe.each([
  ['project', '/project/p1/'],
  ['thread', '/t1/'],
])("a %s's checkout, read right after", (_kind, prefix) => {
  test.each(Object.entries(WRITES))('%s', async (route, { before, body, path, sameAnswer }) => {
    const prepared = (await before?.()) ?? '';
    const app = new Hono<any>();
    app.use('*', async (c, next) => {
      c.set('userId', 'u1');
      await next();
    });
    for (const routes of ROUTES) app.route('/', routes);

    invalidateCheckout(cwd);
    const old = await readBack();
    const res = await app.request(`${prefix}${path?.(prepared) ?? route}`, {
      method: 'POST',
      ...(body && {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body(prepared)),
      }),
    });
    expect({ status: res.status, body: await res.text() }).toMatchObject({ status: 200 });

    const read = await readBack();
    invalidateCheckout(cwd);
    expect(read).toEqual(await readBack());
    if (sameAnswer) expect(read).toEqual(old);
    else expect(read).not.toEqual(old);
  });
});

test('every route that writes is in the table', () => {
  const posts = ROUTES.flatMap(({ routes }) => routes).flatMap(({ method, path }) =>
    method === 'POST' ? [path.replace(/^\/(project\/:projectId|:threadId)\//, '')] : [],
  );
  const known = [...Object.keys(WRITES), ...Object.keys(LEFT_OUT)];
  expect([...new Set(posts)].sort()).toEqual(known.sort());
});
