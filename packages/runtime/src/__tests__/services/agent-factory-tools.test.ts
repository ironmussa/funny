/**
 * The factory tools of the `funny` MCP server (openspec factory-agent-tools):
 * what they send, that the thread comes from the grant and never from the
 * model, and that a server refusal is a tool error the agent can read.
 */
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  describeRun,
  factoryToolDefinitions,
  hasProjectFactory,
} from '../../services/agent-factory-tools.js';

const request = vi.fn();
const THREAD = 'thread-1';

const tool = (name: string) => {
  const found = factoryToolDefinitions({ threadId: THREAD, userId: 'alice' }, request).find(
    (definition) => definition.name === name,
  );
  if (!found) throw new Error(`${name} is not registered`);
  return async (args: Record<string, unknown>) => {
    const result = await found.run(args, undefined);
    const [first] = result.content;
    return { isError: result.isError, text: first.type === 'text' ? first.text : '' };
  };
};

const held = {
  id: 'run-1',
  issueNumber: 451,
  prUrl: 'https://github.com/o/r/pull/469',
  state: 'waiting_human',
  currentStep: 'merge',
  waitReason: null,
  failureReason: 'high risk',
  risk: {
    level: 'high',
    headSha: 'c2b585c51b2e99',
    reasons: ['touches a migration'],
    changedLines: 680,
  },
  approvedSha: null,
  awaitsApproval: true,
  approvalRequest: null,
};

beforeEach(() => request.mockReset());

describe('funny_factory_runs', () => {
  test('lists the runs with their state, risk and what they wait for', async () => {
    request.mockResolvedValue({
      factory: true,
      runs: [
        held,
        {
          ...held,
          id: 'run-2',
          issueNumber: 487,
          state: 'requested',
          currentStep: null,
          failureReason: null,
          risk: null,
          awaitsApproval: false,
          waitReason: { kind: 'paths-overlap', blockers: [482] },
        },
      ],
    });
    const result = await tool('funny_factory_runs')({});
    expect(request).toHaveBeenCalledWith('data:factory_list_runs', { threadId: THREAD });
    expect(result.isError).toBeFalsy();
    expect(result.text).toContain('2 factory run(s)');
    expect(result.text).toContain('#451 — waiting_human (step merge) — run run-1');
    expect(result.text).toContain('risk: high at c2b585c, 680 changed lines');
    expect(result.text).toContain('waits for a member to approve merging it');
    // The board's words, then the kind: an agent quotes what the member sees.
    expect(result.text).toContain('waits: Waiting for #482 · same files (paths-overlap)');
  });

  test('says so when there is no factory, and when the server refuses', async () => {
    request.mockResolvedValue({ factory: false, runs: [] });
    expect((await tool('funny_factory_runs')({})).text).toContain('no issue factory');

    request.mockResolvedValue({ error: 'refused', message: 'Not in a sandbox thread.' });
    expect(await tool('funny_factory_runs')({})).toEqual({
      isError: true,
      text: 'Not in a sandbox thread.',
    });

    // The data channel's own denial.
    request.mockResolvedValue({ type: 'data:ack', success: false, error: 'Forbidden' });
    expect((await tool('funny_factory_runs')({})).isError).toBe(true);

    request.mockRejectedValue(new Error('transport down'));
    expect(await tool('funny_factory_runs')({})).toEqual({
      isError: true,
      text: 'Could not read the factory runs.',
    });
  });
});

describe('funny_factory_control', () => {
  test('sends the run and the action for the granted thread, whatever the model adds', async () => {
    request.mockResolvedValue({ run: { ...held, state: 'queued', awaitsApproval: false } });
    const result = await tool('funny_factory_control')({
      runId: 'run-1',
      action: 'retry',
      // A model cannot aim the tool at another thread or user.
      threadId: 'someone-elses-thread',
      userId: 'bob',
    });
    expect(request).toHaveBeenCalledWith('data:factory_control_run', {
      runId: 'run-1',
      action: 'retry',
      threadId: THREAD,
    });
    expect(result.text).toContain('Retried.');
    expect(result.text).toContain('#451 — queued');
  });

  test('offers no approve action', () => {
    const control = factoryToolDefinitions({ threadId: THREAD, userId: 'alice' }, request).find(
      (definition) => definition.name === 'funny_factory_control',
    );
    const action = control?.schema.action;
    expect(action?.safeParse('retry').success).toBe(true);
    expect(action?.safeParse('stop').success).toBe(true);
    expect(action?.safeParse('approve-merge').success).toBe(false);
  });

  // A named control the server checks against the run's state, never a state to write.
  test('offers mark-done and close-replaced-pr, and no state names', () => {
    const control = factoryToolDefinitions({ threadId: THREAD, userId: 'alice' }, request).find(
      (definition) => definition.name === 'funny_factory_control',
    );
    const action = control?.schema.action;
    expect(action?.safeParse('mark-done').success).toBe(true);
    expect(action?.safeParse('close-replaced-pr').success).toBe(true);
    for (const state of ['done', 'merged', 'failed', 'split']) {
      expect(action?.safeParse(state).success).toBe(false);
    }
  });

  test('says what mark-done did', async () => {
    request.mockResolvedValue({ run: { ...held, state: 'done', awaitsApproval: false } });
    const result = await tool('funny_factory_control')({ runId: 'run-1', action: 'mark-done' });
    expect(request).toHaveBeenCalledWith('data:factory_control_run', {
      runId: 'run-1',
      action: 'mark-done',
      threadId: THREAD,
    });
    expect(result.text).toContain('Archived.');
    expect(result.text).toContain('#451 — done');
  });

  test('puts a run on hold with its reason, and shows why it is held', async () => {
    request.mockResolvedValue({
      run: { ...held, state: 'on_hold', awaitsApproval: false, holdReason: 'upstream bug' },
    });
    const result = await tool('funny_factory_control')({
      runId: 'run-1',
      action: 'hold',
      reason: 'upstream bug',
    });
    expect(request).toHaveBeenCalledWith('data:factory_control_run', {
      runId: 'run-1',
      action: 'hold',
      reason: 'upstream bug',
      threadId: THREAD,
    });
    expect(result.text).toContain('Put on hold.');
    expect(result.text).toContain('on hold: upstream bug');
  });

  test("passes the board's refusal on as an error", async () => {
    request.mockResolvedValue({ error: 'conflict', message: 'The run has already ended.' });
    expect(await tool('funny_factory_control')({ runId: 'run-1', action: 'stop' })).toEqual({
      isError: true,
      text: 'The run has already ended.',
    });
  });
});

describe('funny_factory_run', () => {
  test('reads one run for the granted thread and says who controlled it, and from where', async () => {
    request.mockResolvedValue({
      run: {
        ...held,
        state: 'done',
        awaitsApproval: false,
        issueTitle: 'Fix the parser',
        flowName: 'issue-to-merge',
        flowSteps: ['triage', 'implement'],
        startedAt: '2026-11-26T01:49:41Z',
        admittedAt: null,
        completedAt: '2026-11-26T01:51:52Z',
        triage: {
          decision: 'too_big',
          at: '2026-11-26T01:51:25Z',
          items: [],
          existing: [461, 462],
          splitInto: [],
          partsClosedAt: null,
        },
        reviews: [],
        threads: [{ role: 'triage', threadId: 't-triage' }],
        history: [
          {
            kind: 'factory.stop',
            title: 'Stopped the factory run for #451 (asked by an agent)',
            status: 'succeeded',
            origin: 'implicit',
            threadId: 't-agent',
            at: '2026-11-26T01:51:52Z',
            error: null,
          },
        ],
      },
    });
    const result = await tool('funny_factory_run')({ runId: 'run-1', threadId: 'other' });
    expect(request).toHaveBeenCalledWith('data:factory_get_run', {
      runId: 'run-1',
      threadId: THREAD,
    });
    expect(result.isError).toBeUndefined();
    expect(result.text).toContain('tracked by #461, #462');
    expect(result.text).toContain('threads: triage t-triage');
    expect(result.text).toContain('factory.stop (succeeded, asked by an agent in thread t-agent)');
  });

  // openspec factory-definition-and-measurement, 4.8.
  test('shows an open gate and says only a member answers it', async () => {
    request.mockResolvedValue({
      run: {
        ...held,
        state: 'reviewing',
        currentStep: 'confirm-schema',
        failureReason: 'waiting at gate confirm-schema: Approve the migration?',
        risk: null,
        awaitsApproval: false,
        controls: ['stop'],
        issueTitle: null,
        flowName: null,
        flowSteps: [],
        startedAt: '2026-11-26T01:49:41Z',
        admittedAt: null,
        completedAt: null,
        triage: null,
        reviews: [],
        threads: [],
        history: [],
        openGates: [
          {
            stepId: 'confirm-schema',
            visit: '1',
            message: 'Approve the migration?',
            headSha: 'c2b585c51b2e99',
            openedAt: '2026-11-26T02:00:00Z',
            expiresAt: null,
          },
        ],
      },
    });
    const result = await tool('funny_factory_run')({ runId: 'run-1' });
    expect(result.text).toContain(
      'gate confirm-schema open for c2b585c since 2026-11-26T02:00:00Z: Approve the migration?',
    );
    expect(result.text).toContain('only a member answers it, on the factory board');
    expect(result.text).toContain('controls: stop');
  });

  // openspec project-orchestrator-tools, 4.4.
  test("lists the run's findings, marked as another agent's report, and none when it has none", async () => {
    const detail = {
      ...held,
      state: 'merged',
      awaitsApproval: false,
      issueTitle: null,
      flowName: null,
      flowSteps: [],
      startedAt: '2026-11-26T01:49:41Z',
      admittedAt: null,
      completedAt: null,
      triage: null,
      reviews: [],
      threads: [],
      history: [],
    };
    request.mockResolvedValueOnce({
      run: {
        ...detail,
        findings: [
          {
            id: 'f1',
            kind: 'flaky-test',
            title: 'Flaky login e2e',
            detail: 'Fails 1 in 5',
            paths: ['e2e/login.spec.ts'],
            state: 'open',
            issueNumber: null,
            dismissReason: null,
          },
          {
            id: 'f2',
            kind: 'bug',
            title: 'Null deref',
            detail: '',
            paths: [],
            state: 'issue_opened',
            issueNumber: 91,
            dismissReason: null,
          },
        ],
      },
    });
    const withFindings = await tool('funny_factory_run')({ runId: 'run-1' });
    expect(withFindings.text).toContain("findings (reported by the run's implementing agent):");
    expect(withFindings.text).toContain('finding f1 — flaky-test — open');
    expect(withFindings.text).toContain('paths: e2e/login.spec.ts');
    expect(withFindings.text).toMatch(/<<<finding f1 by another agent nonce=[0-9a-f]+/);
    expect(withFindings.text).toContain('finding f2 — bug — became #91');

    request.mockResolvedValueOnce({ run: { ...detail, findings: [] } });
    const none = await tool('funny_factory_run')({ runId: 'run-1' });
    expect(none.text).not.toContain('findings');
  });

  test('a run of another factory is an error the agent can read', async () => {
    request.mockResolvedValue({ error: 'not-found', message: 'Run not found.' });
    expect(await tool('funny_factory_run')({ runId: 'nope' })).toEqual({
      isError: true,
      text: 'Run not found.',
    });
  });
});

describe('funny_factory_request_approval', () => {
  test('asks, and says nothing is approved', async () => {
    request.mockResolvedValue({
      requestId: 'q1',
      sha: 'c2b585c51b2e99',
      state: 'pending',
      created: true,
    });
    const result = await tool('funny_factory_request_approval')({ runId: 'run-1' });
    expect(request).toHaveBeenCalledWith('data:factory_request_approval', {
      runId: 'run-1',
      threadId: THREAD,
    });
    expect(result.text).toContain('Asked the user to approve merging commit c2b585c');
    expect(result.text).toContain('Nothing is approved yet');
  });

  test('asking twice reports the existing request', async () => {
    request.mockResolvedValue({
      requestId: 'q1',
      sha: 'c2b585c51b2e99',
      state: 'pending',
      created: false,
    });
    const result = await tool('funny_factory_request_approval')({ runId: 'run-1' });
    expect(result.text).toContain('already asked');
    expect(result.text).toContain('No second card');
  });

  test('a run that is not held is an error the agent can read', async () => {
    request.mockResolvedValue({
      error: 'conflict',
      message: 'This run is not waiting for an approval of a high-risk change.',
    });
    const result = await tool('funny_factory_request_approval')({ runId: 'run-1' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('not waiting for an approval');
  });
});

describe('hasProjectFactory', () => {
  test('asks the server for the thread, and only its "no factory" answer hides the tools', async () => {
    request.mockResolvedValue({ type: 'data:factory_status_response', factory: false });
    expect(await hasProjectFactory(THREAD, request)).toBe(false);
    expect(request).toHaveBeenCalledWith('data:factory_status', { threadId: THREAD });

    request.mockResolvedValue({ type: 'data:factory_status_response', factory: true });
    expect(await hasProjectFactory(THREAD, request)).toBe(true);
  });

  test('a refusal, an unknown answer or a lost connection keep the tools listed', async () => {
    request.mockResolvedValue({ error: 'refused', message: 'no' });
    expect(await hasProjectFactory(THREAD, request)).toBe(true);
    // A server from before the operation.
    request.mockResolvedValue(null);
    expect(await hasProjectFactory(THREAD, request)).toBe(true);
    request.mockRejectedValue(new Error('gRPC runner transport not initialized'));
    expect(await hasProjectFactory(THREAD, request)).toBe(true);
  });
});

describe('describeRun', () => {
  test('shows an approval and a request state', () => {
    const described = describeRun({
      ...held,
      state: 'merging',
      awaitsApproval: false,
      approvedSha: 'c2b585c51b2e99',
      approvalRequest: { id: 'q1', state: 'approved', sha: 'c2b585c51b2e99' },
    });
    expect(described).toContain('merge approved by a member at c2b585c');
    expect(described).toContain('approval request approved for c2b585c');
  });

  test('a run held again lists what changed since the approved commit', () => {
    const described = describeRun({
      ...held,
      approvedSha: 'c2b585c51b2e99',
      sinceApproval: {
        approvedSha: 'c2b585c51b2e99',
        lines: 8,
        files: ['src/new.ts', 'src/a.ts'],
        moreFiles: 2,
        newFiles: ['src/new.ts'],
        newRiskKeys: ['ci'],
      },
    });
    expect(described).toContain('since the approval of c2b585c: 8 lines of the change differ');
    expect(described).toContain('- src/new.ts (not in the approved change)');
    expect(described).toContain('- src/a.ts\n');
    expect(described).toContain('… and 2 more');
    expect(described).toContain('new risk reason: ci');
  });

  test('a difference that could not be computed says so', () => {
    const described = describeRun({
      ...held,
      sinceApproval: {
        approvedSha: 'c2b585c51b2e99',
        lines: null,
        files: [],
        moreFiles: 0,
        newFiles: [],
        newRiskKeys: [],
      },
    });
    expect(described).toContain('the difference could not be computed');
  });
});

describe('funny_factory_send_issues', () => {
  test('sends the issues and the flow for this thread, and reads what was queued', async () => {
    request.mockResolvedValue({
      type: 'data:factory_submit_issues_response',
      flowName: 'issue-to-pr',
      accepted: [12],
      refused: [{ issue: 15, reason: 'closed', message: 'Issue #15 is closed.' }],
    });
    const result = await tool('funny_factory_send_issues')({
      issueNumbers: [12, 15],
      flowName: 'issue-to-pr',
      threadId: 'someone-else',
    });
    expect(request).toHaveBeenCalledWith('data:factory_submit_issues', {
      issueNumbers: [12, 15],
      flowName: 'issue-to-pr',
      threadId: THREAD,
    });
    expect(result.isError).toBeFalsy();
    expect(result.text).toContain('Queued #12 in the factory (flow issue-to-pr)');
    expect(result.text).toContain('#15 not sent: Issue #15 is closed.');
  });

  test("without a flow it sends none, so the server uses the factory's default", async () => {
    request.mockResolvedValue({ flowName: 'issue-to-merge', accepted: [], refused: [] });
    const result = await tool('funny_factory_send_issues')({ issueNumbers: [3] });
    expect(request).toHaveBeenCalledWith('data:factory_submit_issues', {
      issueNumbers: [3],
      threadId: THREAD,
    });
    expect(result.text).toContain('No issue was queued (flow issue-to-merge).');
  });

  test('a refusal is a tool error with the server message', async () => {
    request.mockResolvedValue({
      error: 'refused',
      message: 'The factory tools are not available in a sandbox thread.',
    });
    const result = await tool('funny_factory_send_issues')({ issueNumbers: [3] });
    expect(result).toEqual({
      isError: true,
      text: 'The factory tools are not available in a sandbox thread.',
    });
  });
});
