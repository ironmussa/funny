import { beforeEach, describe, expect, mock, test } from 'bun:test';

import { render, screen } from '@testing-library/react';

import { buildProject } from '@/data/projects/testing';
import { buildThread, buildThreadWithMessages } from '@/data/threads/testing';
import { useThreadStore } from '@/stores/thread-store';

const thread = buildThread({ id: 'thread-1', projectId: 'project-1', worktreePath: undefined });
const project = buildProject({ id: 'project-1', path: '/repos/funny' });

const reads = { thread: 0, projects: 0 };

const actualThreadHooks = { ...(await import('@/data/threads/hooks')) };
mock.module('@/data/threads/hooks', () => ({
  ...actualThreadHooks,
  useThreadById: (threadId: string | null | undefined) => {
    reads.thread++;
    return threadId === thread.id ? thread : undefined;
  },
}));

const actualProjectHooks = { ...(await import('@/data/projects/hooks')) };
mock.module('@/data/projects/hooks', () => ({
  ...actualProjectHooks,
  useProjects: () => {
    reads.projects++;
    return [project];
  },
}));

const { ThreadProvider, useThreadProjectId, useThreadWorkspacePath, useOptionalThreadProjectId } =
  await import('@/stores/thread-context');

function Consumer({ index }: { index: number }) {
  const projectId = useThreadProjectId();
  const optionalProjectId = useOptionalThreadProjectId();
  const path = useThreadWorkspacePath();
  return <div data-testid={`consumer-${index}`}>{`${projectId}|${optionalProjectId}|${path}`}</div>;
}

describe('ThreadProvider', () => {
  beforeEach(() => {
    // The hooks read the loaded thread, with the row's fields on top.
    useThreadStore.setState({
      threadDataById: { 'thread-1': buildThreadWithMessages({ ...thread }) },
    });
  });

  // A thread view has hundreds of consumers (every tool card). When each ran
  // its own live queries for the thread row and the projects, opening a thread
  // of 200 to 300 rows spent hundreds of milliseconds building them.
  test('reads the thread row and the projects once, whatever the number of consumers', () => {
    reads.thread = 0;
    reads.projects = 0;

    render(
      <ThreadProvider threadId="thread-1">
        {Array.from({ length: 20 }, (_, index) => (
          <Consumer key={index} index={index} />
        ))}
      </ThreadProvider>,
    );

    expect(screen.getByTestId('consumer-0').textContent).toBe('project-1|project-1|/repos/funny');
    expect(screen.getByTestId('consumer-19').textContent).toBe('project-1|project-1|/repos/funny');
    expect(reads.thread).toBe(1);
    expect(reads.projects).toBe(1);
  });

  test('the worktree is the workspace path of a worktree thread', () => {
    const worktree = buildThread({
      id: 'thread-1',
      projectId: 'project-1',
      worktreePath: '/worktrees/feature',
    });
    Object.assign(thread, worktree);
    useThreadStore.setState({
      threadDataById: { 'thread-1': buildThreadWithMessages({ ...thread }) },
    });

    render(
      <ThreadProvider threadId="thread-1">
        <Consumer index={0} />
      </ThreadProvider>,
    );

    expect(screen.getByTestId('consumer-0').textContent).toBe(
      'project-1|project-1|/worktrees/feature',
    );
  });

  test('a hook that needs a thread throws outside a provider', () => {
    const error = console.error;
    console.error = () => {};
    try {
      expect(() => render(<Consumer index={0} />)).toThrow(/ThreadProvider/);
    } finally {
      console.error = error;
    }
  });
});
