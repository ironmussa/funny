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
    expect(screen.getByTestId('worktree-move-starting')).toBeTruthy();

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
  });

  test('once the tool returns it shows the branch and the worktree the thread runs in', () => {
    renderCard(
      envelope(
        'Created the worktree /wt/task on branch app/task-abc123 from main; …\n\n' +
          'branch: app/task-abc123\nworktree: /wt/task',
      ),
    );
    const done = screen.getByTestId('worktree-move-done');
    expect(done.textContent).toContain('app/task-abc123');
    expect(done.textContent).toContain('/wt/task');
  });

  test('a refused move shows why', () => {
    renderCard(
      envelope('Could not move the thread to a worktree: Thread is already in worktree mode', true),
    );
    expect(screen.getByTestId('worktree-move-error').textContent).toContain(
      'already in worktree mode',
    );
  });
});
