/** The label over a read-only thread's composer, and its way to a thread that can write. */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { Thread } from '@funny/shared';
import { fireEvent, screen } from '@testing-library/react';

import { ReadOnlyThreadNotice } from '@/components/thread/ReadOnlyThreadNotice';
import { seedAutomations } from '@/data/automations/testing';
import { projectRoleQuery } from '@/data/projects/role';
import { getDataLayer } from '@/data/runtime';
import { buildThread } from '@/data/threads/testing';
import { useUIStore } from '@/stores/ui-store';

import { buildAutomation } from '../helpers/builders-lib';
import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';
import { renderWithProviders } from '../helpers/render';

function show(thread: Partial<Thread>, role = 'owner') {
  getDataLayer().queryClient.setQueryData(projectRoleQuery('p1').queryKey, role);
  renderWithProviders(
    <ReadOnlyThreadNotice
      thread={buildThread({ id: 't1', projectId: 'p1', title: 'Slow operations', ...thread })}
    />,
  );
}

describe('ReadOnlyThreadNotice', () => {
  beforeEach(() => {
    installTestDataLayer();
  });
  afterEach(() => {
    useUIStore.getState().clearIssueContext();
    resetTestDataLayer();
  });

  test('nothing over the composer of a normal thread', () => {
    show({ readOnly: false });
    expect(screen.queryByTestId('read-only-thread-notice')).toBeNull();
  });

  test('continues in a new worktree thread with links to the thread and its issues', () => {
    seedAutomations({
      inbox: [
        {
          run: {
            id: 'r1',
            automationId: 'a1',
            threadId: 't1',
            status: 'completed',
            triageStatus: 'pending',
            startedAt: '2026-12-28T00:00:00Z',
            issues: [
              { number: 8, url: 'https://github.com/o/r/issues/8', findings: 1, findingIds: [] },
            ],
          },
          automation: buildAutomation({ id: 'a1' }),
        },
      ],
    });
    show({ readOnly: true });
    fireEvent.click(screen.getByTestId('read-only-thread-continue'));
    const context = useUIStore.getState().newThreadIssueContext;
    expect(context).toMatchObject({
      title: 'Slow operations',
      worktree: true,
      continuesThread: true,
    });
    expect(context?.prompt).toContain('/threads?thread=t1');
    expect(context?.prompt).toContain('#8 https://github.com/o/r/issues/8');
  });

  test('says it is read-only, with no way out, to who may not start threads', () => {
    show({ readOnly: true }, 'viewer');
    expect(screen.getByTestId('read-only-thread-notice')).toBeInTheDocument();
    expect(screen.queryByTestId('read-only-thread-continue')).toBeNull();
  });
});
