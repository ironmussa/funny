import { describe, test, expect, vi, beforeEach, mock } from 'bun:test';

import { waitFor } from '@funny/test-kit';

const mocks = (() => ({
  createWorktree: vi.fn(),
  setupWorktree: vi.fn(),
  worktreeSparseExclude: vi.fn((_projectPath: string) => ({
    patterns: [] as string[],
    ignored: [] as string[],
  })),
  emitToUser: vi.fn(),
  spans: [] as Array<{
    name: string;
    attributes: Record<string, unknown>;
    status?: string;
    error?: string;
    parentSpanId?: string;
  }>,
  histograms: [] as Array<{ name: string; attributes?: Record<string, unknown> }>,
  sendRemoteData: vi.fn(async (_type: string, _payload: Record<string, any>) => ({ ok: true })),
}))();

mock.module('../../services/remote-data-channel.js', () => ({
  sendRemoteData: mocks.sendRemoteData,
}));

mock.module('@funny/core/git', () => ({
  createWorktree: mocks.createWorktree,
  configuredWorktreeRoot: () => '/fast',
}));
mock.module('@funny/core/ports', () => ({
  setupWorktree: mocks.setupWorktree,
  worktreeSparseExclude: mocks.worktreeSparseExclude,
}));
mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
mock.module('../../services/ws-broker.js', () => ({
  wsBroker: { emit: vi.fn(), emitToUser: mocks.emitToUser },
}));
mock.module('../../lib/telemetry.js', () => {
  let n = 0;
  return {
    startSpan: (
      name: string,
      opts?: { parentSpanId?: string; attributes?: Record<string, unknown> },
    ) => {
      const spanId = `s${++n}`;
      const handle = {
        traceId: 't1',
        spanId,
        name,
        attributes: { ...opts?.attributes },
        durationMs: 0,
        end(status?: string, error?: string) {
          mocks.spans.push({
            name: handle.name,
            attributes: handle.attributes,
            status,
            error,
            parentSpanId: opts?.parentSpanId,
          });
        },
      };
      return handle;
    },
    recordHistogram: (name: string, _value: number, opts?: { attributes?: object }) => {
      mocks.histograms.push({ name, attributes: opts?.attributes as Record<string, unknown> });
    },
  };
});

import { err, ok } from 'neverthrow';

import { prepareWorktree } from '../../services/thread-service/worktree-preparation.js';

const params = {
  projectPath: '/repo',
  branchName: 'app/feature-abc123',
  baseBranch: 'master',
  userId: 'u-1',
  threadId: 't-1',
  flow: 'create' as const,
};

type Progress = (step: string, label: string, status: string, error?: string) => void;

describe('prepareWorktree', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.spans.length = 0;
    mocks.histograms.length = 0;
  });

  test('records a span per phase and per setup step, and still forwards progress', async () => {
    mocks.createWorktree.mockImplementation(async (...args: unknown[]) => {
      const onProgress = args[3] as Progress;
      onProgress('worktree:create', 'Creating worktree', 'running');
      onProgress('worktree:create', 'Creating worktree', 'completed');
      return ok('/fast/.funny-worktrees/repo-1/wt');
    });
    mocks.setupWorktree.mockImplementation(async (...args: unknown[]) => {
      const onProgress = args[2] as Progress;
      onProgress('cmd:bun install', 'bun install', 'running');
      onProgress('cmd:bun install', 'bun install', 'completed');
      onProgress('cmd:false', 'false', 'running');
      onProgress('cmd:false', 'false', 'failed', 'exit 1');
      return ok({ ports: [], postCreateErrors: ['"false": exit 1'] });
    });

    const result = await prepareWorktree(params);

    expect(result._unsafeUnwrap()).toBe('/fast/.funny-worktrees/repo-1/wt');
    expect(mocks.emitToUser).toHaveBeenCalledTimes(6);

    const steps = mocks.spans.filter((s) => s.name === 'worktree.setup.step');
    expect(steps.map((s) => [s.attributes.step, s.attributes.status, s.status])).toEqual([
      ['worktree:create', 'completed', 'ok'],
      ['cmd:bun install', 'completed', 'ok'],
      ['cmd:false', 'failed', 'error'],
    ]);
    expect(steps[2].error).toBe('exit 1');

    const root = mocks.spans.find((s) => s.name === 'worktree.prepare')!;
    expect(root.status).toBe('ok');
    expect(root.attributes).toMatchObject({
      flow: 'create',
      outcome: 'ok',
      'worktree.root_configured': true,
      'post_create.errors': 1,
    });
    // An array path: bun reads a dotted string as a nested path, never as one key.
    expect(root.attributes).toHaveProperty(['create.ms']);
    expect(root.attributes).toHaveProperty(['post_create.ms']);
    // Phases and steps hang off the root span.
    const children = mocks.spans.filter((s) => s.name !== 'worktree.prepare');
    expect(children.every((s) => s.parentSpanId === 's1')).toBe(true);
    expect(mocks.spans.map((s) => s.name)).toContain('worktree.create');
    expect(mocks.spans.map((s) => s.name)).toContain('worktree.post_create');

    expect(mocks.histograms.map((h) => h.name)).toEqual([
      'worktree.setup.step.duration',
      'worktree.setup.step.duration',
      'worktree.setup.step.duration',
      'worktree.prepare.duration',
    ]);
  });

  test('a failed checkout returns the error and skips the setup', async () => {
    mocks.createWorktree.mockResolvedValue(err(new Error('disk full')));

    const result = await prepareWorktree(params);

    expect(result.isErr()).toBe(true);
    expect(mocks.setupWorktree).not.toHaveBeenCalled();
    const root = mocks.spans.find((s) => s.name === 'worktree.prepare')!;
    expect(root.attributes.outcome).toBe('create_failed');
    expect(root.status).toBe('error');
  });

  test('a throw mid-step closes the open step span and propagates', async () => {
    mocks.createWorktree.mockResolvedValue(ok('/wt'));
    mocks.setupWorktree.mockImplementation(async (...args: unknown[]) => {
      (args[2] as Progress)('cmd:bun install', 'bun install', 'running');
      throw new Error('unexpected');
    });

    await expect(prepareWorktree(params)).rejects.toThrow('unexpected');

    const step = mocks.spans.find((s) => s.name === 'worktree.setup.step')!;
    expect(step.attributes.status).toBe('unfinished');
    const root = mocks.spans.find((s) => s.name === 'worktree.prepare')!;
    expect(root.attributes.outcome).toBe('error');
  });

  describe('activity', () => {
    const reports = (type: string) =>
      mocks.sendRemoteData.mock.calls.filter(([t]) => t === type).map(([, p]) => p);
    const terminal = () =>
      waitFor(() => {
        const last = reports('data:activity_update').find((p) => p.patch.status);
        expect(last).toBeDefined();
        return last!.patch;
      });

    test('records each setup step and succeeds when setup is clean', async () => {
      mocks.createWorktree.mockImplementation(async (...args: unknown[]) => {
        (args[3] as Progress)('worktree:create', 'Creating worktree', 'running');
        return ok('/wt');
      });
      mocks.setupWorktree.mockImplementation(async (...args: unknown[]) => {
        (args[2] as Progress)('cmd:bun install', 'bun install', 'running');
        return ok({ ports: [], postCreateErrors: [] });
      });

      await prepareWorktree({ ...params, projectId: 'p-1' });

      expect(await terminal()).toEqual({ status: 'succeeded' });
      expect(reports('data:activity_start')[0]).toMatchObject({
        kind: 'worktree.setup',
        projectId: 'p-1',
        threadId: 't-1',
        input: { branch: 'app/feature-abc123', baseBranch: 'master' },
      });
      expect(
        reports('data:activity_update')
          .map((p) => p.patch.step)
          .filter(Boolean),
      ).toEqual(['Creating worktree', 'bun install']);
    });

    test('a failed startup command fails the activity but keeps the worktree', async () => {
      mocks.createWorktree.mockResolvedValue(ok('/wt'));
      mocks.setupWorktree.mockResolvedValue(
        ok({ ports: [], postCreateErrors: ['"bun install": exit 1'] }),
      );

      const result = await prepareWorktree(params);

      expect(result._unsafeUnwrap()).toBe('/wt');
      expect(await terminal()).toEqual({
        status: 'failed',
        error: 'Setup failed: "bun install": exit 1',
      });
    });
  });

  test("passes the project's worktree.exclude patterns to createWorktree", async () => {
    const sparse = { patterns: ['/*', '!/design/art/'], ignored: ['../outside'] };
    mocks.worktreeSparseExclude.mockImplementation(() => sparse);
    mocks.createWorktree.mockImplementation(async () => ok('/fast/.funny-worktrees/repo-1/wt'));
    mocks.setupWorktree.mockImplementation(async () => ok({ ports: [], postCreateErrors: [] }));

    await prepareWorktree(params);

    expect(mocks.worktreeSparseExclude).toHaveBeenCalledWith('/repo');
    expect(mocks.createWorktree.mock.calls[0]?.[4]).toMatchObject({ sparseExclude: sparse });
  });
});
