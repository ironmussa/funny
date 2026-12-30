import { afterEach, beforeEach, expect, mock, test } from 'bun:test';

import { act, cleanup, render } from '@testing-library/react';
import { createRef, useEffect } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';

import { useSidebarProjectStore } from '@/stores/sidebar-project-store';

let submit: () => void = () => {};
const createThread = mock(async () => true);
void mock.module('@/components/SlideUpPrompt', () => ({
  SlideUpPrompt: ({
    onSubmit,
  }: {
    onSubmit: (prompt: string, opts: { model: string }) => void;
  }) => {
    submit = () => onSubmit('do it', { model: 'sonnet' });
    return null;
  },
}));
void mock.module('@/hooks/use-thread-creation', () => ({
  useThreadCreation: () => ({ creating: false, createThread }),
}));

const { KanbanView } = await import('@/components/KanbanView');
type Handle = import('@/components/KanbanView').KanbanViewHandle;

let search = '';
function Search() {
  const location = useLocation();
  useEffect(() => {
    search = location.search;
  }, [location.search]);
  return null;
}

beforeEach(() => useSidebarProjectStore.getState().setProjectIds(['a']));
afterEach(() => {
  cleanup();
  useSidebarProjectStore.getState().setProjectIds([]);
});

test('a thread sent to a project outside the filter adds that project to it', async () => {
  const board = createRef<Handle>();
  render(
    <MemoryRouter initialEntries={['/kanban?projects=a']}>
      <Search />
      <KanbanView ref={board} threads={[]} projectId="a" />
    </MemoryRouter>,
  );
  act(() => board.current?.addThread('b'));
  expect(new URLSearchParams(search).get('projects')).toBe('a');
  await act(async () => submit());
  expect(createThread).toHaveBeenCalledTimes(1);
  expect(new URLSearchParams(search).get('projects')).toBe('a,b');
});
