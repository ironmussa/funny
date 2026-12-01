import { beforeEach, describe, expect, test } from 'bun:test';

import { act, screen } from '@testing-library/react';

import { WorktreeMoveCard } from '@/components/tool-cards/WorktreeMoveCard';
import { useThreadStore } from '@/stores/thread-store';

import { renderWithProviders } from '../helpers/render';

// Imported after the Vite `?url` plugin is registered (dispatch reaches
// use-dictation's `pcm-worklet.js?url`).
const { dispatchToolCard } = await import('@/components/tool-cards/dispatch');

const THREAD = 'thread-1';

/** The MCP envelope a finished call's output is stored as. */
const envelope = (text: string, isError = false) =>
  JSON.stringify({ content: [{ type: 'text', text }], isError });

const renderCard = (output?: string) =>
  renderWithProviders(<WorktreeMoveCard output={output} displayTime={null} />, {
    threadId: THREAD,
  });

beforeEach(() => {
  useThreadStore.setState({ setupProgressByThread: {} });
});

describe('WorktreeMoveCard', () => {
  test('the tool call gets the worktree card', () => {
    renderWithProviders(
      <>
        {dispatchToolCard({
          name: 'mcp__funny__funny_move_to_worktree',
          parsed: {},
          displayTime: null,
        } as Parameters<typeof dispatchToolCard>[0])}
      </>,
      { threadId: THREAD },
    );
    expect(screen.getByTestId('worktree-move-card')).toBeTruthy();
  });

  test('while the tool runs it follows the setup steps of its thread live', () => {
    renderCard();
    expect(screen.getByTestId('worktree-move-create').dataset.status).toBe('running');
    expect(screen.getByTestId('worktree-move-switch').dataset.status).toBe('pending');

    act(() => {
      useThreadStore.getState().handleWSWorktreeSetup(THREAD, {
        step: 'worktree:create',
        label: 'Creating worktree',
        status: 'completed',
      });
      useThreadStore.getState().handleWSWorktreeSetup(THREAD, {
        step: 'cmd:bun install',
        label: 'bun install',
        status: 'running',
      });
    });

    const steps = screen.getByTestId('worktree-move-steps');
    expect(steps.textContent).toContain('Creating worktree');
    expect(steps.textContent).toContain('bun install');
    // The thread moves only once the worktree is ready.
    expect(screen.getByTestId('worktree-move-switch').dataset.status).toBe('pending');
  });

  test('a failed setup step shows its error', () => {
    renderCard();
    act(() => {
      useThreadStore.getState().handleWSWorktreeSetup(THREAD, {
        step: 'worktree:create',
        label: 'Creating worktree',
        status: 'failed',
        error: 'fatal: a branch named x already exists',
      });
    });
    expect(screen.getByTestId('worktree-move-steps').textContent).toContain('already exists');
    expect(screen.getByTestId('worktree-move-card').textContent).toContain('Could not move');
    expect(screen.getByTestId('worktree-move-create').dataset.status).toBe('failed');
  });

  test('once the tool returns it shows the worktree created, then the thread moved to it', () => {
    renderCard(
      envelope(
        'Created the worktree /wt/task on branch app/task-abc123 from main; …\n\n' +
          'branch: app/task-abc123\nworktree: /wt/task\n' +
          'step: completed Creating worktree\nstep: completed bun install',
      ),
    );
    const create = screen.getByTestId('worktree-move-create');
    expect(create.dataset.status).toBe('completed');
    expect(create.textContent).toContain('Worktree created');
    expect(create.textContent).toContain('/wt/task');
    // The steps stay after the live events are gone (a reload, or setup_complete).
    expect(screen.getByTestId('worktree-move-steps').textContent).toContain('bun install');
    const moved = screen.getByTestId('worktree-move-switch');
    expect(moved.dataset.status).toBe('completed');
    expect(moved.textContent).toContain('Thread moved to the worktree');
    expect(moved.textContent).toContain('app/task-abc123');
  });

  test('after the tool returns it follows the setup that goes on in the background', () => {
    act(() => {
      useThreadStore.getState().handleWSWorktreeSetup(THREAD, {
        step: 'cmd:bun install',
        label: 'bun install',
        status: 'running',
      });
    });
    renderCard(
      envelope(
        'Created the worktree /wt/task on branch app/task-abc123 from main; …\n\n' +
          'branch: app/task-abc123\nworktree: /wt/task\nstep: completed Creating worktree',
      ),
    );

    const steps = screen.getByTestId('worktree-move-steps');
    expect(steps.textContent).toContain('bun install');
    expect(screen.getByTestId('worktree-move-switch').dataset.status).toBe('completed');
  });

  test('lists the files whose changes moved and the ones that stayed, with why', () => {
    renderCard(
      envelope(
        'Created the worktree /wt/task on branch app/task …\n\n' +
          'branch: app/task\nworktree: /wt/task\n' +
          'carried: src/a.ts\ncarried: src/new file.ts\n' +
          'left: src/staged.ts\tit has staged changes',
      ),
    );
    const carried = screen.getByTestId('worktree-move-carried');
    expect(carried.textContent).toContain('src/a.ts');
    expect(carried.textContent).toContain('src/new file.ts');
    const left = screen.getByTestId('worktree-move-left');
    expect(left.textContent).toContain('src/staged.ts');
    expect(left.textContent).toContain('it has staged changes');
  });

  test('a move that carried nothing shows no changes section', () => {
    renderCard(envelope('Created …\n\nbranch: app/task\nworktree: /wt/task'));
    expect(screen.queryByTestId('worktree-move-changes')).toBeNull();
  });

  test('a refused move shows why', () => {
    renderCard(
      envelope('Could not move the thread to a worktree: Thread is already in worktree mode', true),
    );
    expect(screen.getByTestId('worktree-move-error').textContent).toContain(
      'already in worktree mode',
    );
    expect(screen.getByTestId('worktree-move-switch').dataset.status).toBe('pending');
  });
});
