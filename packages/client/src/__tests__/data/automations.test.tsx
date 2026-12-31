import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { Automation, AutomationRun, InboxItem } from '@funny/shared';
import type { DomainError } from '@funny/shared/errors';
import { advanceTimersByTimeAsync } from '@funny/test-kit';
import { act, renderHook, waitFor } from '@testing-library/react';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import {
  checkRepository,
  createAutomation,
  deleteAutomation,
  saveToRepository,
  setAutomationEnabled,
  triageRun,
  triageRuns,
  triggerAutomation,
  turnOffRepoAutomation,
  turnOnRepoAutomation,
  updateAutomation,
} from '@/data/automations/actions';
import { tryCheck } from '@/data/automations/check-trial';
import { handleRunCompleted, handleRunStarted } from '@/data/automations/events';
import {
  useAutomationInbox,
  useProjectAutomations,
  useRepoAutomations,
} from '@/data/automations/hooks';
import { INBOX_ISSUES_REFRESH_MS, watchInboxIssues } from '@/data/automations/inbox-issues';
import { loadAutomations, loadInbox } from '@/data/automations/loaders';
import { getAutomationsData, getInboxData, getRunsData } from '@/data/automations/store';
import { seedAutomations } from '@/data/automations/testing';
import { applyFactoryChanged } from '@/data/factory/queries';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';

import { buildAutomation } from '../helpers/builders-lib';
import { deferred, installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const api = (() => ({
  listAutomations: vi.fn(),
  createAutomation: vi.fn(),
  updateAutomation: vi.fn(),
  deleteAutomation: vi.fn(),
  triggerAutomation: vi.fn(),
  getAutomationRun: vi.fn(),
  listAutomationRuns: vi.fn(),
  getAutomationInbox: vi.fn(),
  triageRun: vi.fn(),
  tryCheck: vi.fn(),
  checkTrial: vi.fn(),
  repository: vi.fn(),
  checkRepository: vi.fn(),
  turnOnAutomation: vi.fn(),
  turnOffAutomation: vi.fn(),
  saveToRepository: vi.fn(),
}))();
mock.module('@/lib/api/automations', () => ({ automationsApi: api }));

const effects = (() => ({ emit: vi.fn() }))();
mock.module('@/platform/client-composition', () => ({
  clientComposition: { platform: { effects } },
}));

const automation = (id: string, overrides: Partial<Automation> = {}) =>
  buildAutomation({ id, projectId: 'p1', name: id, enabled: true, ...overrides });
const run = (id: string, overrides: Partial<AutomationRun> = {}): AutomationRun => ({
  id,
  automationId: 'a1',
  threadId: 't1',
  status: 'completed',
  triageStatus: 'pending',
  startedAt: '2026-01-01T00:00:00.000Z',
  completedAt: '2026-01-01T00:01:00.000Z',
  ...overrides,
});
const thread = buildThread({ id: 't1', projectId: 'p1', title: 'run' });
const item = (r: AutomationRun): InboxItem => ({ run: r, automation: automation('a1'), thread });
const newAutomation = { projectId: 'p1', name: 'new', prompt: 'Check', schedule: '0 9 * * *' };
const failure: DomainError = { type: 'INTERNAL', message: 'boom' };

beforeEach(() => {
  vi.clearAllMocks();
  installTestDataLayer();
});
afterEach(() => resetTestDataLayer());

describe('automations', () => {
  test("loading one project's automations leaves other projects alone", async () => {
    seedAutomations({
      automations: [automation('other', { projectId: 'p2' }), automation('gone')],
    });
    api.listAutomations.mockReturnValue(okAsync([automation('a1')]));
    await loadAutomations('p1');
    expect([...getAutomationsData().collection.keys()].sort()).toEqual(['a1', 'other']);
  });

  test('a created automation goes to the top of its project; a failed one toasts', async () => {
    seedAutomations({ automations: [automation('a1')] });
    api.createAutomation.mockReturnValueOnce(okAsync(automation('new')));
    await createAutomation(newAutomation);
    const { result } = renderHook(() => useProjectAutomations('p1'));
    await waitFor(() => expect(result.current.map((a) => a.id)).toEqual(['new', 'a1']));

    api.createAutomation.mockReturnValueOnce(errAsync(failure));
    expect((await act(() => createAutomation(newAutomation))).isErr()).toBe(true);
    expect(effects.emit).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }));
  });

  test('run now toasts success once the server accepts it, and error when it refuses', async () => {
    seedAutomations({ automations: [automation('a1', { name: 'Nightly triage' })] });
    api.triggerAutomation.mockReturnValueOnce(okAsync({ runId: 'r1', threadId: 't1' }));
    expect((await triggerAutomation('a1')).isOk()).toBe(true);
    expect(effects.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'success',
        message: expect.stringContaining('Nightly triage'),
      }),
    );

    effects.emit.mockClear();
    api.triggerAutomation.mockReturnValueOnce(errAsync(failure));
    expect((await triggerAutomation('a1')).isErr()).toBe(true);
    expect(effects.emit).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }));
    expect(effects.emit).not.toHaveBeenCalledWith(expect.objectContaining({ level: 'success' }));
  });

  test('a refused edit rolls back; a confirmed delete removes the row', async () => {
    seedAutomations({ automations: [automation('a1')] });
    const gate = deferred<void>();
    api.updateAutomation.mockReturnValue(
      new ResultAsync(gate.promise.then(() => errAsync<Automation, DomainError>(failure))),
    );
    const pending = updateAutomation('a1', { enabled: false });
    expect(getAutomationsData().read('a1')?.enabled).toBe(false);
    gate.resolve();
    await pending;
    expect(getAutomationsData().read('a1')?.enabled).toBe(true);

    api.deleteAutomation.mockReturnValue(okAsync({ ok: true }));
    await deleteAutomation('a1');
    expect(getAutomationsData().read('a1')).toBeUndefined();
  });
});

describe('inbox', () => {
  test('counts pending items; loads close together share one request', async () => {
    api.getAutomationInbox.mockReturnValue(
      okAsync([item(run('r1')), item(run('r2', { triageStatus: 'reviewed' }))]),
    );
    await Promise.all([loadInbox(), loadInbox()]);
    await loadInbox();
    expect(api.getAutomationInbox).toHaveBeenCalledTimes(1);
    const { result } = renderHook(() => useAutomationInbox());
    await waitFor(() => expect(result.current.inbox).toHaveLength(2));
    expect(result.current.pendingCount).toBe(1);
  });

  test('triage shows at once and rolls back when refused', async () => {
    seedAutomations({ inbox: [item(run('r1'))] });
    api.triageRun.mockReturnValue(errAsync(failure));
    const pending = triageRun('r1', 'reviewed');
    expect(getInboxData().read('r1')?.run.triageStatus).toBe('reviewed');
    await pending;
    expect(getInboxData().read('r1')?.run.triageStatus).toBe('pending');
  });

  test('triage toasts once the server accepts it, and only an error when it refuses', async () => {
    seedAutomations({ inbox: [item(run('r1'))] });
    api.triageRun.mockReturnValueOnce(errAsync(failure));
    await triageRun('r1', 'dismissed');
    expect(effects.emit).not.toHaveBeenCalledWith(expect.objectContaining({ level: 'success' }));

    api.triageRun.mockReturnValueOnce(okAsync({ ok: true }));
    await triageRun('r1', 'dismissed');
    expect(effects.emit).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'success', message: 'Run dismissed' }),
    );
  });

  test('a bulk triage shows one toast that counts the runs it changed', async () => {
    seedAutomations({ inbox: [item(run('r1')), item(run('r2')), item(run('r3'))] });
    api.triageRun.mockImplementation((id: string) =>
      id === 'r3' ? errAsync(failure) : okAsync({ ok: true }),
    );
    await triageRuns(['r1', 'r2', 'r3'], 'reviewed');
    const successes = effects.emit.mock.calls.filter(([effect]) => effect.level === 'success');
    expect(successes).toEqual([
      [{ type: 'toast', level: 'success', message: '2 runs marked as reviewed' }],
    ]);
  });

  test('a completed run joins the inbox from cached rows without a reload', () => {
    seedAutomations({ automations: [automation('a1')] });
    seedProjectThreads({ p1: [thread] });
    handleRunCompleted({
      automationId: 'a1',
      runId: 'r9',
      threadId: 't1',
      status: 'completed',
      hasFindings: true,
    });
    expect(getInboxData().getSynced('r9')?.run).toMatchObject({ status: 'completed' });
    expect(api.getAutomationInbox).not.toHaveBeenCalled();
  });

  test('a failed run keeps its cause, and a later completed one solves the ones before it', () => {
    const failed = { status: 'failed' as const, startedAt: '2020-01-01T07:00:00.000Z' };
    seedAutomations({
      automations: [automation('a1'), automation('a2')],
      inbox: [item(run('r1', failed)), item(run('other', { ...failed, automationId: 'a2' }))],
    });
    seedProjectThreads({ p1: [thread] });
    const ids = { automationId: 'a1', threadId: 't1', hasFindings: false };
    handleRunCompleted({ ...ids, runId: 'r8', status: 'failed', failure: 'agent' });
    expect(getInboxData().getSynced('r8')?.run.failure).toBe('agent');
    expect(getInboxData().getSynced('r1')?.run.solvedBy).toBeUndefined();
    handleRunCompleted({ ...ids, runId: 'r9', status: 'completed' });
    expect(getInboxData().getSynced('r1')?.run.solvedBy?.runId).toBe('r9');
    expect(getInboxData().getSynced('other')?.run.solvedBy).toBeUndefined();
  });

  test('a started run joins the inbox as running and does not count as pending', async () => {
    seedAutomations({ automations: [automation('a1')], inbox: [item(run('r1'))] });
    seedProjectThreads({ p1: [thread] });
    handleRunStarted({ automationId: 'a1', runId: 'r9', threadId: 't1' });
    expect(getInboxData().getSynced('r9')?.run).toMatchObject({ status: 'running' });
    const { result } = renderHook(() => useAutomationInbox());
    await waitFor(() => expect(result.current.inbox).toHaveLength(2));
    expect(result.current.pendingCount).toBe(1);

    act(() =>
      handleRunCompleted({
        automationId: 'a1',
        runId: 'r9',
        threadId: 't1',
        status: 'completed',
        hasFindings: true,
      }),
    );
    await waitFor(() => expect(result.current.pendingCount).toBe(2));
    expect(api.getAutomationInbox).not.toHaveBeenCalled();
  });

  test('a run of an automation that opens issues reloads the inbox, which has their numbers', () => {
    const opening = {
      ...item(run('r1')),
      automation: automation('a1', { issues: { mode: 'grouped' } }),
    };
    seedAutomations({ inbox: [opening] });
    handleRunCompleted({
      automationId: 'a1',
      runId: 'r1',
      threadId: 't1',
      status: 'completed',
      hasFindings: true,
    });
    expect(api.getAutomationInbox).toHaveBeenCalledTimes(1);
  });

  test('without the automation or thread cached, a completed run reloads the inbox', () => {
    api.getAutomationInbox.mockReturnValue(okAsync([]));
    handleRunCompleted({
      automationId: 'a1',
      runId: 'r9',
      threadId: 't1',
      status: 'failed',
      hasFindings: false,
    });
    expect(api.getAutomationInbox).toHaveBeenCalledTimes(1);
  });
});

describe('where the issues of the inbox are in the factory', () => {
  const issue = { number: 7, url: '', findings: 1, findingIds: [] };
  const changed = (projectId: string) => applyFactoryChanged({ projectId, kinds: ['run'] });

  beforeEach(() => {
    vi.useFakeTimers();
    api.getAutomationInbox.mockReturnValue(okAsync([item(run('r1', { issues: [issue] }))]));
    seedAutomations({ inbox: [item(run('r1', { issues: [issue] }))] });
  });
  afterEach(() => vi.useRealTimers());

  test('a burst of changes reads the shown inbox once, also right after another read', async () => {
    const stop = watchInboxIssues();
    changed('p1');
    await advanceTimersByTimeAsync(INBOX_ISSUES_REFRESH_MS - 500);
    await loadInbox();
    changed('p1');
    await advanceTimersByTimeAsync(500);
    expect(api.getAutomationInbox).toHaveBeenCalledTimes(2);
    await advanceTimersByTimeAsync(INBOX_ISSUES_REFRESH_MS);
    expect(api.getAutomationInbox).toHaveBeenCalledTimes(2);
    stop();
  });

  test('a hidden inbox, or a project with no issues in it, reads nothing', async () => {
    changed('p1');
    const stop = watchInboxIssues();
    changed('p2');
    await advanceTimersByTimeAsync(INBOX_ISSUES_REFRESH_MS);
    changed('p1');
    stop();
    await advanceTimersByTimeAsync(INBOX_ISSUES_REFRESH_MS);
    expect(api.getAutomationInbox).not.toHaveBeenCalled();
  });
});

describe('runs with a check', () => {
  const ids = { automationId: 'a1', runId: 'r9' };
  beforeEach(() => {
    seedAutomations({ automations: [automation('a1')], runs: [run('r1')] });
    seedProjectThreads({ p1: [thread] });
  });

  test('a checking run shows in the history only, until its agent starts', () => {
    handleRunStarted({ ...ids, threadId: '', checking: true });
    const checking = getRunsData().getSynced('r9');
    expect(checking).toMatchObject({ status: 'checking' });
    expect(checking?.threadId).toBeUndefined();
    expect(getInboxData().getSynced('r9')).toBeUndefined();

    handleRunStarted({ ...ids, threadId: 't1' });
    expect(getRunsData().getSynced('r9')).toMatchObject({
      status: 'running',
      threadId: 't1',
      startedAt: checking?.startedAt,
    });
    expect(getInboxData().getSynced('r9')?.run.status).toBe('running');
  });

  test('a check that found nothing new ends in the history, not in the inbox', () => {
    handleRunStarted({ ...ids, threadId: '', checking: true });
    handleRunCompleted({
      ...ids,
      threadId: '',
      status: 'completed',
      hasFindings: false,
      summary: 'Nothing new',
    });
    expect(getRunsData().getSynced('r9')).toMatchObject({
      status: 'completed',
      summary: 'Nothing new',
    });
    expect(getInboxData().getSynced('r9')).toBeUndefined();
    expect(api.getAutomationInbox).not.toHaveBeenCalled();
  });

  test('a run that failed before its agent joins the inbox without a thread', () => {
    handleRunCompleted({ ...ids, threadId: '', status: 'failed', hasFindings: false });
    const row = getInboxData().getSynced('r9');
    expect(row?.run.status).toBe('failed');
    expect(row?.thread).toBeUndefined();
    expect(getRunsData().getSynced('r9')?.status).toBe('failed');
    expect(api.getAutomationInbox).not.toHaveBeenCalled();
  });

  test('a late start does not reopen a run that ended', () => {
    handleRunCompleted({ ...ids, threadId: 't1', status: 'completed', hasFindings: true });
    handleRunStarted({ ...ids, threadId: 't1' });
    expect(getRunsData().getSynced('r9')?.status).toBe('completed');
    expect(getInboxData().getSynced('r9')?.run.status).toBe('completed');
  });
});

describe('trying a check', () => {
  const check = { command: 'scan', findings_exit_codes: [0], timeout_minutes: 10 };

  test('asks until it ends, through a failed read', async () => {
    api.tryCheck.mockReturnValue(okAsync({ jobId: 'j1' }));
    const done = { state: 'done', count: 1, findings: ['a.ts: unused'] };
    api.checkTrial
      .mockReturnValueOnce(okAsync({ state: 'running' }))
      .mockReturnValueOnce(errAsync(failure))
      .mockReturnValueOnce(okAsync(done));
    expect(await tryCheck('p1', check, new AbortController().signal, 1)).toMatchObject(done);
    expect(api.checkTrial).toHaveBeenCalledTimes(3);
  });

  test('a refused start says why; an aborted one stops asking', async () => {
    api.tryCheck.mockReturnValueOnce(errAsync(failure));
    const { signal } = new AbortController();
    expect(await tryCheck('p1', check, signal, 1)).toEqual({ state: 'failed', reason: 'boom' });

    api.tryCheck.mockReturnValueOnce(okAsync({ jobId: 'j1' }));
    const controller = new AbortController();
    const pending = tryCheck('p1', check, controller.signal, 60_000);
    controller.abort();
    expect(await pending).toBeNull();
    expect(api.checkTrial).not.toHaveBeenCalled();
  });
});

const lastToast = () => effects.emit.mock.calls.at(-1)?.[0];

describe('turning on or off one made in funny', () => {
  beforeEach(() => seedAutomations({ automations: [automation('a1')] }));

  test.each([
    [true, 'on'],
    [false, 'off'],
  ])('enabled: %p says it is turned %s', async (enabled, word) => {
    api.updateAutomation.mockReturnValueOnce(okAsync(automation('a1', { enabled })));
    await setAutomationEnabled(automation('a1'), enabled);
    expect(api.updateAutomation).toHaveBeenCalledWith('a1', { enabled });
    expect(effects.emit).toHaveBeenCalledTimes(1);
    expect(lastToast()).toMatchObject({ level: 'success', message: `"a1" turned ${word}` });
  });

  test('a refused one only says why', async () => {
    api.updateAutomation.mockReturnValueOnce(errAsync(failure));
    await setAutomationEnabled(automation('a1'), false);
    expect(effects.emit).toHaveBeenCalledTimes(1);
    expect(lastToast()).toMatchObject({ level: 'error' });
  });
});

describe("the repository's automations", () => {
  const listed = (enabled: boolean) => ({
    checkedAt: '2026-12-24T00:00:00.000Z',
    automations: [{ id: 'dead-code', path: 'x.yaml', removed: false, checkVersion: 'v1', enabled }],
  });
  const openList = () => renderHook(() => useRepoAutomations('p1'));

  test('turning one on adds it to the list and asks again who has it on', async () => {
    api.repository.mockReturnValueOnce(okAsync(listed(false)));
    const { result } = openList();
    await waitFor(() => expect(result.current?.automations[0]?.enabled).toBe(false));

    api.repository.mockReturnValueOnce(okAsync(listed(true)));
    api.turnOnAutomation.mockReturnValueOnce(okAsync(automation('a9', { source: 'repo' })));
    await act(() => turnOnRepoAutomation({ id: 'dead-code', checkVersion: 'v1' }));
    expect(api.turnOnAutomation).toHaveBeenCalledWith({ id: 'dead-code', checkVersion: 'v1' });
    expect(getAutomationsData().collection.has('a9')).toBe(true);
    await waitFor(() => expect(result.current?.automations[0]?.enabled).toBe(true));
    expect(lastToast()).toMatchObject({ level: 'success', message: '"a9" turned on' });
  });

  test('approving a change says so, not that it was turned on', async () => {
    api.turnOnAutomation.mockReturnValueOnce(okAsync(automation('a9', { source: 'repo' })));
    await turnOnRepoAutomation({ id: 'dead-code', checkVersion: 'v2', awaitsApproval: true });
    expect(lastToast()).toMatchObject({ level: 'success', message: 'Change to "a9" approved' });
  });

  test('a refused activation toasts and shows how the automation is now', async () => {
    api.repository.mockReturnValueOnce(okAsync(listed(false)));
    const { result } = openList();
    await waitFor(() => expect(result.current).toBeDefined());

    api.repository.mockReturnValueOnce(okAsync(listed(true)));
    api.turnOnAutomation.mockReturnValueOnce(errAsync(failure));
    await act(() => turnOnRepoAutomation({ id: 'dead-code', checkVersion: 'v1' }));
    expect(effects.emit).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }));
    await waitFor(() => expect(result.current?.automations[0]?.enabled).toBe(true));
  });

  test("turning one off stops the owner's row", async () => {
    seedAutomations({ automations: [automation('a9', { source: 'repo' })] });
    api.turnOffAutomation.mockReturnValueOnce(okAsync({ ok: true }));
    await turnOffRepoAutomation({ id: 'dead-code', automationId: 'a9' });
    expect(getAutomationsData().collection.get('a9')?.enabled).toBe(false);
    expect(lastToast()).toMatchObject({ level: 'success', message: '"dead-code" turned off' });
  });

  test('checking now shows what the server read, without a second request', async () => {
    api.repository.mockReturnValueOnce(okAsync(listed(false)));
    const { result } = openList();
    await waitFor(() => expect(result.current).toBeDefined());
    api.checkRepository.mockReturnValueOnce(okAsync(listed(true)));
    await act(() => checkRepository('p1'));
    await waitFor(() => expect(result.current?.automations[0]?.enabled).toBe(true));
    expect(api.repository).toHaveBeenCalledTimes(1);
  });

  test('a saved automation keeps the link to its pull request', async () => {
    seedAutomations({ automations: [automation('a1')] });
    const url = 'https://github.com/acme/app/pull/1';
    api.saveToRepository.mockReturnValueOnce(okAsync({ url }));
    await saveToRepository('a1', 'dead-code');
    expect(getAutomationsData().collection.get('a1')?.pendingPullRequest).toBe(url);
  });
});
