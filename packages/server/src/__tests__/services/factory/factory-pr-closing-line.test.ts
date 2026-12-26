/**
 * `create_pr` makes sure the pull request the agent opened closes the run's
 * issue (issue #787: the issues of #738 and #767 stayed open after the merge,
 * because the agent left `Closes #N` out of the body).
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { errAsync, ok, okAsync } from 'neverthrow';

import { log } from '../../../lib/logger.js';
import {
  testProvider,
  type StepTestHost,
} from '../../../services/factory/engine/factory-step-capabilities/testing.js';
import type { HostAccessError } from '../../../services/factory/host/index.js';

const scope = {
  runId: 'r1',
  userId: 'alice',
  projectId: 'p1',
  repo: 'Acme/web.app',
  mode: 'worktree' as const,
  issueNumber: 751,
  issueTitle: 'Fix it',
  branch: 'factory/issue-751-r1',
};

const refused: HostAccessError = { kind: 'github-error', message: 'GitHub answered 502' };

/** A host whose pull request #9 has `body`, and what the step did to it. */
function hostWith(initial: string, over: Partial<StepTestHost> = {}) {
  const pull = { body: initial, reads: 0, edits: new Array<string>() };
  const written: Record<string, unknown>[] = [];
  const bodyPort = {
    read: () => {
      pull.reads += 1;
      return okAsync(pull.body);
    },
    write: (_pr: unknown, body: string) => {
      pull.edits.push(body);
      pull.body = body;
      return okAsync(undefined);
    },
  };
  const hostOver = (body: unknown): StepTestHost => ({
    scope,
    threadIds: [],
    prUrl: null,
    launchStartedAt: null,
    findLaunched: async () => null,
    launch: async () => ok({ thread: { id: 't' }, threadId: 't', runnerId: 'r' }) as never,
    waitThread: async () => ({ status: 'completed' as const, output: 'done' }),
    github: {
      branchAhead: () => okAsync(true),
      commentOnIssue: () => okAsync(undefined),
      findPullRequest: () =>
        okAsync({ number: 9, url: 'https://github.com/Acme/web.app/pull/9', baseRef: 'main' }),
      pullRequests: { body } as never,
    },
    record: async (update) => void written.push({ ...update }),
    signal: new AbortController().signal,
    ...over,
  });
  /** Run the step as a new attempt does: a provider of its own. */
  const createPr = (body: unknown = bodyPort) =>
    testProvider(hostOver(body)).createPr({ cwd: '', title: 'Fix it' });
  return { pull, written, bodyPort, createPr };
}

describe("create_pr: the pull request closes the run's issue", () => {
  let warn: ReturnType<typeof spyOn<typeof log, 'warn'>>;
  beforeEach(() => {
    warn = spyOn(log, 'warn').mockImplementation(() => log);
  });
  afterEach(() => {
    warn.mockRestore();
  });

  test('a body with no closing line gets one, after the text the agent wrote', async () => {
    const host = hostWith('## Summary\n\nFixed the crash.');
    expect(await host.createPr()).toMatchObject({ ok: true, metadata: { number: 9 } });
    expect(host.pull.edits).toEqual(['## Summary\n\nFixed the crash.\n\nCloses #751']);
    expect(warn).not.toHaveBeenCalled();
  });

  test('an empty body becomes the closing line alone', async () => {
    const host = hostWith('');
    await host.createPr();
    expect(host.pull.edits).toEqual(['Closes #751']);
  });

  test('running the step again adds no second line', async () => {
    // The unclosed fence hides what follows it from GitHub; it must not hide the line from us.
    for (const body of ['Fixed the crash.', 'Fixed the crash.\r\n', 'Output:\n```\nfailed']) {
      const host = hostWith(body);
      await host.createPr();
      await host.createPr();
      expect(host.pull.edits).toEqual([`${body}\n\nCloses #751`]);
    }
  });

  test.each([
    ...['close', 'closes', 'closed', 'fix', 'fixes', 'fixed', 'resolve', 'resolves', 'resolved'],
    'Closes',
    'FIXES',
    'Closes:',
    'resolved:',
  ])('a body that says "%s #751" is left alone', async (word) => {
    for (const reference of ['#751', 'Acme/web.app#751', 'acme/Web.App#751']) {
      const host = hostWith(`Summary.\r\n\r\n${word} ${reference}.\r\n`);
      expect(await host.createPr()).toMatchObject({ ok: true });
      expect(host.pull.reads).toBe(1);
      expect(host.pull.edits).toEqual([]);
    }
  });

  test('a closing line after code is seen', async () => {
    const host = hostWith('Ran `bun test`:\n\n```sh\nfailed\n```\n\n- Closes #751');
    await host.createPr();
    expect(host.pull.reads).toBe(1);
    expect(host.pull.edits).toEqual([]);
  });

  test.each([
    ['a bare mention', 'The crash of #751.'],
    ['another issue that starts with the same digits', 'Closes #7510'],
    ['another issue', 'Closes #75, #751'],
    ['the same number in another repository', 'Closes other/web.app#751'],
    ['a repository whose name only looks alike', 'Closes Acme/webXapp#751'],
    ['a word that only ends in a closing one', 'A hotfix #751'],
    ['a closing line quoted as code', 'The agent left `Closes #751` out.'],
    ['a closing line in a code block', 'Before:\n\n````md\n```\nCloses #751\n```\n````'],
    ['a closing line in an HTML comment', 'Done.\n<!-- Closes #751 -->'],
  ])('%s does not count', async (_what, body) => {
    const host = hostWith(body);
    expect(await host.createPr()).toMatchObject({ ok: true });
    expect(host.pull.edits).toEqual([`${body}\n\nCloses #751`]);
  });

  test('a run without an issue reads and edits nothing', async () => {
    const host = hostWith('A change nobody filed.', {
      scope: { ...scope, issueNumber: null },
    });
    expect(await host.createPr()).toMatchObject({ ok: true });
    expect(host.pull).toMatchObject({ reads: 0, edits: [] });
  });

  test('a read or an edit the host refuses leaves the step ok, with a warning', async () => {
    const host = hostWith('Fixed the crash.');
    for (const failing of [
      { ...host.bodyPort, read: () => errAsync(refused) },
      { ...host.bodyPort, write: () => errAsync(refused) },
    ]) {
      warn.mockClear();
      expect(await host.createPr(failing)).toMatchObject({ ok: true, metadata: { number: 9 } });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          namespace: 'factory',
          runId: 'r1',
          issue: 751,
          error: 'GitHub answered 502',
        }),
      );
    }
    expect(host.pull.edits).toEqual([]);
    expect(host.written.map((update) => update.state)).toEqual(['pr_open', 'pr_open']);
  });

  test('a host that cannot edit bodies leaves the step ok', async () => {
    const host = hostWith('Fixed the crash.');
    expect(await host.createPr(null)).toMatchObject({ ok: true });
    expect(host.pull.edits).toEqual([]);
  });

  test('a pull request that cannot be pointed at its base is not edited', async () => {
    const host = hostWith('Fixed the crash.', { defaultBranch: () => okAsync('develop') });
    expect(await host.createPr()).toMatchObject({ ok: false });
    expect(host.pull.edits).toEqual([]);
  });
});
