/** What a click on an activity opens (`lib/activity-target.ts`). */
import { describe, expect, test } from 'bun:test';

import type { Activity } from '@funny/shared';

import { buildActivity } from '@/data/activities/testing';
import { type ActivityTarget, activityTarget, activityTargetLabelKey } from '@/lib/activity-target';
import en from '@/locales/en/translation.json';

const of = (kind: string, input: Activity['input'], fields: Partial<Activity> = {}) =>
  activityTarget(
    buildActivity({ kind, input, status: 'succeeded', projectId: 'p1', threadId: 't1', ...fields }),
    (id) => id === 't1' || id === 't2',
  );

const thread: ActivityTarget = { to: 'thread', threadId: 't1' };

describe('activityTarget', () => {
  test('a thread operation opens its thread, also when it worked', () => {
    expect(of('worktree.setup', {})).toEqual(thread);
    expect(of('git.workflow', { action: 'push' })).toEqual({ ...thread, tool: 'changes' });
    expect(of('sandbox.wake', {}, { status: 'failed' })).toEqual(thread);
  });

  test('once the thread is gone: its project, or nothing for what only the thread shows', () => {
    const gone = { threadId: 'gone' };
    expect(of('git.workflow', { action: 'push' }, gone)).toMatchObject({
      to: 'project',
      projectId: 'p1',
    });
    expect(of('sandbox.wake', {}, gone)).toBeNull();
  });

  test('a message opens the thread that received it', () => {
    const input = { fromThreadId: 't1', toThreadId: 't2' };
    expect(of('thread.message', input)).toEqual({ to: 'thread', threadId: 't2' });
    expect(of('thread.message', { ...input, toThreadId: 'gone' })).toBeNull();
  });

  test('a changed automation is reviewed only while it waits for approval', () => {
    const input = { automationId: 'a1', path: 'x.yaml', fields: ['check'] };
    const target = { to: 'automation', projectId: 'p1', automationId: 'a1' };
    expect(of('automation.definition_changed', input, { status: 'failed' })).toEqual({
      ...target,
      review: true,
    } as ActivityTarget);
    expect(of('automation.definition_changed', input)).toEqual({
      ...target,
      review: false,
    } as ActivityTarget);
    expect(of('automation.skipped', { automationId: 'a1', runningSince: 'x' })).toMatchObject(
      target,
    );
  });

  test('factory rows open the run, the pull request, the lanes or the settings', () => {
    expect(of('factory.retry', { issueNumber: 12 })).toEqual({
      to: 'factoryRun',
      projectId: 'p1',
      issueNumber: 12,
    });
    expect(of('factory.retry', {})).toEqual({ to: 'factory' });
    expect(of('factory.merge', { issueNumber: 12, prNumber: 30 })).toEqual({
      to: 'pr',
      projectId: 'p1',
      number: 30,
    });
    expect(of('factory.disabled', { reason: 'access-lost' })).toEqual({
      to: 'factorySettings',
      projectId: 'p1',
    });
    const lane = { lane: 'ui', branch: 'lane/ui', prNumber: 5 };
    expect(of('factory.lane_sync', { ...lane, event: 'fail', to: 'needs_human' })).toEqual({
      to: 'lanes',
    });
    expect(of('factory.finish_lane', { ...lane, stage: 'needs_human' })).toEqual({ to: 'lanes' });
    expect(of('factory.finish_lane', { ...lane, stage: 'opened' })).toMatchObject({ to: 'pr' });
  });

  test('issue and pull request writes open what they changed', () => {
    expect(of('agent.issue_comment', { issueNumber: 4 })).toMatchObject({ to: 'issue', number: 4 });
    // The issue was not opened: only the thread that asked is left to see.
    expect(of('agent.issue_create', {}, { status: 'failed' })).toEqual(thread);
    expect(of('github.write', { action: 'pr-merge', prNumber: 7 })).toMatchObject({
      to: 'pr',
      number: 7,
    });
    expect(of('github.write', { action: 'pr-bulk' })).toMatchObject({ to: 'project', tool: 'prs' });
    const labelled = (...targets: string[]) => ({
      effects: targets.map((target) => ({ effect: 'issue-labeled' as const, target })),
    });
    const label = { action: 'issue-label' };
    expect(of('github.write', label, labelled('#9'))).toMatchObject({ to: 'issue', number: 9 });
    expect(of('github.write', label, labelled('#9', '#10'))).toMatchObject({ tool: 'issues' });
  });

  test('a failed cleanup opens the worktrees; rows with nothing left to see open nothing', () => {
    expect(of('workspace.prune', {}, { status: 'failed' })).toMatchObject({ tool: 'worktrees' });
    expect(of('workspace.prune', {})).toBeNull();
    expect(of('github.write', { action: 'issue-delete' })).toBeNull();
    expect(of('git.destructive', { action: 'discard' })).toBeNull();
    expect(of('a.kind-of-a-newer-server', {})).toBeNull();
    // An input its kind does not accept.
    expect(of('factory.merge', {})).toBeNull();
  });

  test('every target says what it opens', () => {
    const labels: Record<string, string> = en.activity.open;
    const review = of(
      'automation.definition_changed',
      { automationId: 'a1', path: 'x', fields: [] },
      { status: 'failed' },
    );
    expect(review && activityTargetLabelKey(review)).toBe('activity.open.review');
    for (const to of ['thread', 'project', 'pr', 'issue', 'factoryRun', 'factory', 'lanes']) {
      expect(labels[to]).toBeTruthy();
    }
  });
});
