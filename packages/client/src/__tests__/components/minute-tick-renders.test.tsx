/**
 * The shared minute clock renders a row or a card again only when its label
 * changes. Every row, card and the whole thread view used to render every
 * minute, which blocked the main thread for 125 ms each time.
 */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { ThreadEvent } from '@funny/shared';
import { act } from '@testing-library/react';
import { Profiler, type ReactNode } from 'react';

import { KanbanCard } from '@/components/kanban/KanbanCard';
import { ThreadItem } from '@/components/sidebar/ThreadItem';
import { GitEventCard } from '@/components/thread/GitEventCard';
import { WorkflowEventCard } from '@/components/thread/WorkflowEventCard';
import { WorkflowEventGroup } from '@/components/thread/WorkflowEventGroup';
import { buildThread } from '@/data/threads/testing';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const START = new Date('2026-01-01T12:00:00.000Z').getTime();
const THREE_HOURS_AGO = new Date(START - 3 * 60 * 60_000).toISOString();

const thread = buildThread({
  id: 't1',
  projectId: 'p1',
  title: 'A thread',
  status: 'completed',
  createdAt: THREE_HOURS_AGO,
  completedAt: THREE_HOURS_AGO,
});

function event(type: ThreadEvent['type'], data = '{}'): ThreadEvent {
  return {
    id: `event-${type}`,
    threadId: 't1',
    type,
    data,
    createdAt: THREE_HOURS_AGO,
  };
}

const cases: [string, ReactNode][] = [
  [
    'a sidebar row',
    <ThreadItem key="row" thread={thread} projectPath="" isSelected={false} onSelect={vi.fn()} />,
  ],
  ['a kanban card', <KanbanCard key="card" thread={thread} stage="done" />],
  ['a git card', <GitEventCard key="git" event={event('git:commit', '{"message":"A commit"}')} />],
  ['a workflow step', <WorkflowEventCard key="step" event={event('workflow:review')} />],
  [
    'a workflow group',
    <WorkflowEventGroup
      key="group"
      events={[event('workflow:started'), event('workflow:completed', '{"status":"completed"}')]}
    />,
  ],
];

describe('the minute clock', () => {
  let currentNow: number;

  function passMinutes(minutes: number) {
    for (let i = 0; i < minutes; i++) {
      act(() => {
        currentNow += 60_000;
        vi.advanceTimersByTime(60_000);
      });
    }
  }

  beforeEach(() => {
    vi.useFakeTimers();
    currentNow = START;
    vi.spyOn(Date, 'now').mockImplementation(() => currentNow);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test.each(cases)('renders %s only when its label changes', (_name, element) => {
    let commits = 0;
    const view = renderWithProviders(
      <Profiler id="case" onRender={() => commits++}>
        {element}
      </Profiler>,
    );
    act(() => {
      vi.advanceTimersByTime(0);
    });
    const text = view.container.textContent;
    const settled = commits;

    passMinutes(5);
    expect(commits).toBe(settled);
    expect(view.container.textContent).toBe(text);

    passMinutes(55);
    expect(commits).toBe(settled + 1);
    expect(view.container.textContent).not.toBe(text);
    view.unmount();
  });
});
