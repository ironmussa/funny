import { describe, expect, test, vi, mock, spyOn } from 'bun:test';

import type { GitStatusInfo, Thread } from '@funny/shared';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';

import { useGridThreadOpener } from '@/components/live-columns/grid-thread-opener';
import { ThreadItem } from '@/components/sidebar/ThreadItem';
import {
  attachWorkbenchDock,
  enableWorkbench,
  isToolOpen,
  openTool,
  resetWorkbenchControllerForTests,
  toolPanelId,
} from '@/components/workbench/workbench-controller';
import { seedBackgroundActivity } from '@/data/background/testing';
import { activeFactoryRunsQuery } from '@/data/factory/queries';
import { buildFactoryRun } from '@/data/factory/testing';
import { getDataLayer } from '@/data/runtime';
import { buildThread } from '@/data/threads/testing';
import { api } from '@/lib/api';
import type { FactoryRun } from '@/lib/api/factory';
import { useBrowserLiveThreadsStore } from '@/stores/browser-live-threads-store';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useDesktopPanelStore } from '@/stores/desktop-panel-store';
import { noteDeviceToolCall, useDeviceUsageStore } from '@/stores/device-usage-store';
import { useProjectStore } from '@/stores/project-store';
import { useTerminalStore } from '@/stores/terminal-store';
import { memoryWorkbenchDock } from '@/test-fixtures/workbench-dock';

import { buildJob, buildWatcher } from '../../helpers/builders-lib';
import { mockT } from '../../helpers/mock-i18n';
import { renderWithProviders } from '../../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return buildThread({
    id: 'scratch-1',
    projectId: '',
    isScratch: true,
    title: 'Try a regex',
    status: 'pending',
    createdAt: '2026-07-14T00:00:00.000Z',
    updatedAt: '2026-07-14T00:00:00.000Z',
    ...overrides,
  });
}

describe('ThreadItem', () => {
  test('a pending or running thread shows neither launching nor ready to launch', () => {
    for (const status of ['pending', 'setting_up', 'running'] as const) {
      const { unmount } = renderWithProviders(
        <ThreadItem
          thread={makeThread({ status })}
          projectPath=""
          isSelected={false}
          onSelect={vi.fn()}
        />,
      );

      const row = screen.getByTestId('thread-item-scratch-1');
      expect(row).not.toHaveTextContent('Launching...');
      expect(row).not.toHaveTextContent('Ready to Launch');
      unmount();
    }
  });

  test('a sandbox thread is marked by its powerline’s cloud icon, with no badge', () => {
    renderWithProviders(
      <ThreadItem
        thread={makeThread({
          projectId: 'p1',
          isScratch: false,
          runtime: 'sandbox',
          baseBranch: 'main',
        })}
        projectPath="/tmp/funny"
        subtitle="funny"
        isSelected={false}
        onSelect={vi.fn()}
      />,
    );

    expect(screen.getByTestId('thread-item-scratch-1')).not.toHaveTextContent('Sandbox');
    expect(
      screen.getByTestId('thread-powerline-scratch-1').querySelector('.lucide-cloud'),
    ).not.toBeNull();
  });

  test('a thread row does not show the agent’s last message', () => {
    renderWithProviders(
      <ThreadItem
        thread={makeThread({ status: 'completed', lastAssistantMessage: 'Reading the logs' })}
        projectPath=""
        isSelected={false}
        onSelect={vi.fn()}
      />,
    );

    expect(screen.getByTestId('thread-item-scratch-1')).not.toHaveTextContent('Reading the logs');
  });

  test('a row that asks for it shows the agent’s last message (the thread search)', () => {
    renderWithProviders(
      <ThreadItem
        thread={makeThread({ status: 'completed', lastAssistantMessage: 'Reading the logs' })}
        projectPath=""
        isSelected={false}
        onSelect={vi.fn()}
        showLastMessage
      />,
    );

    expect(screen.getByTestId('thread-item-scratch-1')).toHaveTextContent('Reading the logs');
  });

  test('a search match wins over the last message', () => {
    renderWithProviders(
      <ThreadItem
        thread={makeThread({ status: 'completed', lastAssistantMessage: 'Reading the logs' })}
        projectPath=""
        isSelected={false}
        onSelect={vi.fn()}
        showLastMessage
        search="token"
        contentSnippet="refresh the token first"
      />,
    );

    const row = screen.getByTestId('thread-item-scratch-1');
    expect(row).toHaveTextContent('refresh the token first');
    expect(row).not.toHaveTextContent('Reading the logs');
  });

  test('a running thread the agent already answered in is not shown as launching', () => {
    renderWithProviders(
      <ThreadItem
        thread={makeThread({ status: 'running', lastAssistantMessage: 'Reading the logs' })}
        projectPath=""
        isSelected={false}
        onSelect={vi.fn()}
      />,
    );

    const row = screen.getByTestId('thread-item-scratch-1');
    expect(row).not.toHaveTextContent('Launching...');
    expect(row).not.toHaveTextContent('Reading the logs');
  });

  test('a content match still shows while searching', () => {
    renderWithProviders(
      <ThreadItem
        thread={makeThread({ status: 'completed', lastAssistantMessage: 'Reading the logs' })}
        projectPath=""
        isSelected={false}
        onSelect={vi.fn()}
        search="token"
        contentSnippet="refresh the token first"
      />,
    );

    expect(screen.getByTestId('thread-item-scratch-1')).toHaveTextContent(
      'refresh the token first',
    );
  });

  test('Alt+click opens the thread in a new grid column when the grid is shown', () => {
    const opened: string[] = [];
    useGridThreadOpener.getState().setOpenInNewColumn((id) => opened.push(id));
    const onSelect = vi.fn();
    renderWithProviders(
      <ThreadItem thread={makeThread()} projectPath="" isSelected={false} onSelect={onSelect} />,
    );

    fireEvent.click(screen.getByTestId('thread-item-scratch-1'), { altKey: true });
    expect(opened).toEqual(['scratch-1']);
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('thread-item-scratch-1'));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(opened).toEqual(['scratch-1']);
    useGridThreadOpener.getState().setOpenInNewColumn(null);
  });

  test('Alt+click without the grid selects the thread as a plain click does', () => {
    useGridThreadOpener.getState().setOpenInNewColumn(null);
    const onSelect = vi.fn();
    renderWithProviders(
      <ThreadItem thread={makeThread()} projectPath="" isSelected={false} onSelect={onSelect} />,
    );

    fireEvent.click(screen.getByTestId('thread-item-scratch-1'), { altKey: true });
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  test('the pin is a hover action beside Done, not on the status icon', () => {
    const onPin = vi.fn();
    const { container } = renderWithProviders(
      <ThreadItem
        thread={makeThread({ status: 'completed' })}
        projectPath=""
        isSelected={false}
        onSelect={vi.fn()}
        onArchive={vi.fn()}
        onPin={onPin}
      />,
    );

    const threadButton = screen.getByTestId('thread-item-scratch-1');
    const pinButton = screen.getByTestId('thread-pin-toggle-scratch-1');
    const doneButton = screen.getByTestId('thread-item-done-scratch-1');

    expect(threadButton).not.toContainElement(pinButton);
    expect(pinButton.parentElement).toBe(doneButton.parentElement);
    expect(pinButton).toHaveAttribute('aria-label', 'Pin');
    expect(container.querySelector('button button')).not.toBeInTheDocument();
    fireEvent.click(pinButton);
    expect(onPin).toHaveBeenCalledTimes(1);
  });

  test('a pinned thread offers Unpin, also while it runs', () => {
    renderWithProviders(
      <ThreadItem
        thread={makeThread({ pinned: true, status: 'running' })}
        projectPath=""
        isSelected={false}
        onSelect={vi.fn()}
        onPin={vi.fn()}
      />,
    );

    expect(screen.getByTestId('thread-pin-toggle-scratch-1')).toHaveAttribute(
      'aria-label',
      'Unpin',
    );
  });

  test('the pin is right before the ⋮, with Done at its left, pinned or not', () => {
    const order = (overrides: Parameters<typeof makeThread>[0]) => {
      const { container, unmount } = renderWithProviders(
        <ThreadItem
          thread={makeThread({ status: 'completed', ...overrides })}
          projectPath=""
          isSelected={false}
          onSelect={vi.fn()}
          onPin={vi.fn()}
          onArchive={vi.fn()}
        />,
      );
      const ids = [...container.querySelectorAll('button[data-testid]')].map((button) =>
        button.getAttribute('data-testid')?.replace('-scratch-1', ''),
      );
      unmount();
      return ids;
    };
    const all = ['thread-item-done', 'thread-pin-toggle', 'thread-item-more'];
    expect(order({ pinned: false })).toEqual(all);
    expect(order({ pinned: true })).toEqual(all);
    expect(order({ pinned: true, stage: 'done' })).toEqual(all.slice(1));
  });

  test('the pin of a pinned thread shows without hover, outside the hover actions', () => {
    renderWithProviders(
      <ThreadItem
        thread={makeThread({ pinned: true, status: 'completed' })}
        projectPath=""
        isSelected={false}
        onSelect={vi.fn()}
        onArchive={vi.fn()}
        onPin={vi.fn()}
      />,
    );

    const hidden = (testId: string) => screen.getByTestId(testId).closest('.opacity-0');
    expect(hidden('thread-item-done-scratch-1')).not.toBeNull();
    expect(hidden('thread-pin-toggle-scratch-1')).toBeNull();
  });

  test('the hover Done button moves the thread to done and closes its grid column', async () => {
    const updateStage = spyOn(api, 'updateThreadStage').mockReturnValue(
      okAsync(makeThread({ status: 'completed', stage: 'done' })),
    );
    const remove = vi.fn();
    useGridThreadOpener.getState().setRemove(remove);
    try {
      renderWithProviders(
        <ThreadItem
          thread={makeThread({ status: 'completed', stage: 'in_progress' })}
          projectPath=""
          isSelected={false}
          onSelect={vi.fn()}
          onArchive={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByTestId('thread-item-done-scratch-1'));
      await waitFor(() => expect(updateStage).toHaveBeenCalledWith('scratch-1', 'done'));
      await waitFor(() => expect(remove).toHaveBeenCalledWith('scratch-1'));
    } finally {
      useGridThreadOpener.getState().setRemove(null);
      updateStage.mockRestore();
    }
  });

  test('a failed move to done keeps the thread in its grid column', async () => {
    const updateStage = spyOn(api, 'updateThreadStage').mockReturnValue(
      errAsync({ type: 'INTERNAL', message: 'runner offline' }),
    );
    const remove = vi.fn();
    useGridThreadOpener.getState().setRemove(remove);
    try {
      renderWithProviders(
        <ThreadItem
          thread={makeThread({ status: 'completed', stage: 'in_progress' })}
          projectPath=""
          isSelected={false}
          onSelect={vi.fn()}
          onArchive={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByTestId('thread-item-done-scratch-1'));
      await waitFor(() => expect(updateStage).toHaveBeenCalledWith('scratch-1', 'done'));
      // Let the failed write settle before checking the grid was left alone.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(remove).not.toHaveBeenCalled();
    } finally {
      useGridThreadOpener.getState().setRemove(null);
      updateStage.mockRestore();
    }
  });

  test('the menu does not offer Move to Done: the hover button does', async () => {
    renderWithProviders(
      <ThreadItem
        thread={makeThread({ status: 'completed', stage: 'in_progress' })}
        projectPath=""
        isSelected={false}
        onSelect={vi.fn()}
        onArchive={vi.fn()}
      />,
    );
    expect(screen.getByTestId('thread-item-done-scratch-1')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('thread-item-more-scratch-1'));
    expect(await screen.findByText('sidebar.archive')).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Move to Done' })).not.toBeInTheDocument();
  });

  test('a thread already done is not offered Move to Done', async () => {
    renderWithProviders(
      <ThreadItem
        thread={makeThread({ status: 'completed', stage: 'done' })}
        projectPath=""
        isSelected={false}
        onSelect={vi.fn()}
        onArchive={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('thread-item-done-scratch-1')).not.toBeInTheDocument();
  });

  test('the more-actions menu is reachable by keyboard and labelled', () => {
    renderWithProviders(
      <ThreadItem
        thread={makeThread({ status: 'idle' })}
        projectPath=""
        isSelected={false}
        onSelect={vi.fn()}
      />,
    );

    const more = screen.getByTestId('thread-item-more-scratch-1');
    expect(more).not.toHaveAttribute('tabindex', '-1');
    expect(more).toHaveAccessibleName('Thread actions');
    act(() => more.focus());
    expect(more).toHaveFocus();
  });

  test('does not commit a rename while Enter confirms an IME composition', async () => {
    const onRename = vi.fn();
    renderWithProviders(
      <ThreadItem
        thread={makeThread({ status: 'idle' })}
        projectPath=""
        isSelected={false}
        onSelect={vi.fn()}
        onRename={onRename}
      />,
    );

    fireEvent.click(screen.getByTestId('thread-item-more-scratch-1'));
    fireEvent.click(await screen.findByTestId('thread-rename-scratch-1'));
    const input = screen.getByTestId('thread-rename-input-scratch-1');
    fireEvent.change(input, { target: { value: 'Renamed thread' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });

    expect(onRename).not.toHaveBeenCalled();
    expect(input).toBeInTheDocument();
  });

  test('shows uncommitted work as the diff line', () => {
    const gitStatus: GitStatusInfo = {
      threadId: 't-1',
      branchKey: 'p-1:feat/x',
      state: 'dirty',
      dirtyFileCount: 21,
      unpushedCommitCount: 0,
      unpulledCommitCount: 0,
      hasRemoteBranch: false,
      isMergedIntoBase: false,
      linesAdded: 1218,
      linesDeleted: 801,
    };
    renderWithProviders(
      <ThreadItem
        thread={makeThread({
          id: 't-1',
          projectId: 'p-1',
          isScratch: false,
          status: 'idle',
          branch: 'feat/x',
        })}
        projectPath="/repo"
        isSelected={false}
        onSelect={vi.fn()}
        gitStatus={gitStatus}
      />,
    );

    const dirty = screen.getByTestId('thread-git-dirty-t-1');
    expect(dirty).toHaveTextContent('21');
    expect(dirty).toHaveTextContent('+1218');
    expect(dirty).toHaveTextContent('-801');
  });

  test('shows no git state icon for a clean tree', () => {
    renderWithProviders(
      <ThreadItem
        thread={makeThread({ id: 't-2', projectId: 'p-1', isScratch: false, status: 'idle' })}
        projectPath="/repo"
        isSelected={false}
        onSelect={vi.fn()}
        gitStatus={{
          threadId: 't-2',
          branchKey: 'p-1:main',
          state: 'clean',
          dirtyFileCount: 0,
          unpushedCommitCount: 0,
          unpulledCommitCount: 0,
          hasRemoteBranch: true,
          isMergedIntoBase: false,
          linesAdded: 0,
          linesDeleted: 0,
        }}
      />,
    );

    expect(screen.queryByTestId('thread-git-dirty-t-2')).not.toBeInTheDocument();
    expect(screen.queryByTestId('thread-git-sync-t-2')).not.toBeInTheDocument();
  });

  test('shows uncommitted files and unpushed commits as separate icons', () => {
    renderWithProviders(
      <ThreadItem
        thread={makeThread({
          id: 't-4',
          projectId: 'p-1',
          isScratch: false,
          status: 'idle',
          branch: 'feat/y',
        })}
        projectPath="/repo"
        isSelected={false}
        onSelect={vi.fn()}
        gitStatus={{
          threadId: 't-4',
          branchKey: 'p-1:feat/y',
          state: 'dirty',
          dirtyFileCount: 2,
          unpushedCommitCount: 3,
          unpulledCommitCount: 0,
          hasRemoteBranch: true,
          isMergedIntoBase: false,
          linesAdded: 10,
          linesDeleted: 4,
        }}
      />,
    );

    expect(screen.getByTestId('thread-git-dirty-t-4')).toHaveTextContent('2');
    expect(screen.getByTestId('thread-git-sync-t-4')).toHaveTextContent('3');
    // Both counters sit in one chip, split by a separator
    const group = screen.getByTestId('thread-git-stats-t-4');
    expect(group).toContainElement(screen.getByTestId('thread-git-dirty-t-4'));
    expect(group).toContainElement(screen.getByTestId('thread-git-sync-t-4'));
    expect(group.querySelector('[data-orientation="vertical"]')).not.toBeNull();
  });

  test.each([
    ['pushed', { state: 'pushed', hasRemoteBranch: true, isMergedIntoBase: false }],
    ['merged', { state: 'merged', hasRemoteBranch: true, isMergedIntoBase: true }],
  ] as const)('shows no sync icon for a %s branch (the PR badge carries it)', (_, status) => {
    renderWithProviders(
      <ThreadItem
        thread={makeThread({ id: 't-5', projectId: 'p-1', isScratch: false, status: 'idle' })}
        projectPath="/repo"
        isSelected={false}
        onSelect={vi.fn()}
        gitStatus={{
          threadId: 't-5',
          branchKey: 'p-1:feat/z',
          dirtyFileCount: 0,
          unpushedCommitCount: 0,
          unpulledCommitCount: 0,
          linesAdded: 0,
          linesDeleted: 0,
          ...status,
        }}
      />,
    );

    expect(screen.queryByTestId('thread-git-sync-t-5')).not.toBeInTheDocument();
    // No pending work: the chip itself is not rendered
    expect(screen.queryByTestId('thread-git-stats-t-5')).not.toBeInTheDocument();
  });

  test('shows the PR badge on the title row, not in the powerline', () => {
    renderWithProviders(
      <ThreadItem
        thread={makeThread({
          id: 't-3',
          projectId: 'p-1',
          isScratch: false,
          status: 'idle',
          branch: 'feat/pr',
        })}
        projectPath="/repo"
        subtitle="repo"
        isSelected={false}
        onSelect={vi.fn()}
        gitStatus={{
          threadId: 't-3',
          branchKey: 'p-1:feat/pr',
          state: 'pushed',
          dirtyFileCount: 0,
          unpushedCommitCount: 0,
          unpulledCommitCount: 0,
          hasRemoteBranch: true,
          isMergedIntoBase: false,
          linesAdded: 0,
          linesDeleted: 0,
          prNumber: 731,
          prState: 'OPEN',
        }}
      />,
    );

    const badge = screen.getByTestId('thread-pr-badge-t-3');
    expect(badge).toHaveTextContent('731');
    expect(screen.getByTestId('thread-powerline-t-3').parentElement).not.toContainElement(badge);
    // The PR is grouped with the other git stats in one chip
    expect(screen.getByTestId('thread-git-stats-t-3')).toContainElement(badge);
  });

  test('the PR chip is clickable inside the row without a button inside a button', () => {
    const onSelect = vi.fn();
    const { container } = renderWithProviders(
      <ThreadItem
        thread={makeThread({
          id: 't-4',
          projectId: 'p-1',
          isScratch: false,
          status: 'idle',
          branch: 'feat/pr',
        })}
        projectPath="/repo"
        subtitle="repo"
        isSelected={false}
        onSelect={onSelect}
        gitStatus={{
          threadId: 't-4',
          branchKey: 'p-1:feat/pr',
          state: 'pushed',
          dirtyFileCount: 0,
          unpushedCommitCount: 0,
          unpulledCommitCount: 0,
          hasRemoteBranch: true,
          isMergedIntoBase: false,
          linesAdded: 0,
          linesDeleted: 0,
          prNumber: 52,
          prState: 'OPEN',
          prUrl: 'https://github.com/o/r/pull/52',
        }}
      />,
    );

    // HTML forbids a button or a link inside a <button>; the row is a role=button div.
    expect(container.querySelector('button button, button a')).not.toBeInTheDocument();
    const row = screen.getByTestId('thread-item-t-4');
    expect(row).toHaveAttribute('role', 'button');
    expect(row).toContainElement(screen.getByTestId('thread-pr-badge-t-4'));

    fireEvent.keyDown(row, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  test('shows a browser icon while the thread has a live browser session', () => {
    useBrowserLiveThreadsStore.setState({ byThread: { 't-4': true } });
    renderWithProviders(
      <ThreadItem
        thread={makeThread({ id: 't-4', projectId: 'p-1', isScratch: false, status: 'idle' })}
        projectPath="/repo"
        isSelected={false}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByTestId('thread-browser-open-t-4')).toBeInTheDocument();

    act(() => useBrowserLiveThreadsStore.getState().markClosed('t-4'));
    expect(screen.queryByTestId('thread-browser-open-t-4')).not.toBeInTheDocument();
  });

  test('clicking the browser icon opens the thread and shows its browser in the panel', () => {
    useBrowserLiveThreadsStore.setState({ byThread: { 't-5': true } });
    const showThreadBrowser = vi.fn();
    const restore = useBrowserPanelStore.getState().showThreadBrowser;
    useBrowserPanelStore.setState({ showThreadBrowser });
    const onSelect = vi.fn();
    resetWorkbenchControllerForTests();
    const detach = enableWorkbench(['browser', 'desktop']);
    const memory = memoryWorkbenchDock();
    attachWorkbenchDock(memory.dock);
    // The browser panel is already open, behind another tab: the click must
    // still bring the Browser tab to the front.
    openTool('browser');
    openTool('desktop');
    try {
      renderWithProviders(
        <ThreadItem
          thread={makeThread({ id: 't-5', projectId: 'p-1', isScratch: false, status: 'idle' })}
          projectPath="/repo"
          isSelected={false}
          onSelect={onSelect}
        />,
      );
      fireEvent.click(screen.getByTestId('thread-browser-open-t-5'));
      expect(showThreadBrowser).toHaveBeenCalledWith('t-5');
      expect(memory.dock.panels().find((p) => p.active)?.id).toBe(toolPanelId('browser'));
      expect(onSelect).toHaveBeenCalled();
    } finally {
      useBrowserPanelStore.setState({ showThreadBrowser: restore });
      detach();
      resetWorkbenchControllerForTests();
    }
  });

  test('shows a desktop icon on a thread that used the desktop, and opens the Desktop dock', () => {
    useDesktopPanelStore.setState({ usedBy: {}, byThread: {} });
    resetWorkbenchControllerForTests();
    const detach = enableWorkbench(['desktop']);
    attachWorkbenchDock(memoryWorkbenchDock().dock);
    const onSelect = vi.fn();
    renderWithProviders(
      <ThreadItem
        thread={makeThread({ id: 't-6', projectId: 'p-1', isScratch: false, status: 'idle' })}
        projectPath="/repo"
        isSelected={false}
        onSelect={onSelect}
      />,
    );
    expect(screen.queryByTestId('thread-desktop-open-t-6')).not.toBeInTheDocument();

    act(() =>
      useDesktopPanelStore.getState().applyAction({
        threadId: 't-6',
        seq: 1,
        tool: 'act',
        label: 'click button "7"',
        ok: true,
        at: Date.now(),
      }),
    );
    fireEvent.click(screen.getByTestId('thread-desktop-open-t-6'));
    expect(isToolOpen('desktop')).toBe(true);
    expect(onSelect).toHaveBeenCalled();

    act(() => useDesktopPanelStore.getState().clearThread('t-6'));
    expect(screen.queryByTestId('thread-desktop-open-t-6')).not.toBeInTheDocument();
    detach();
    resetWorkbenchControllerForTests();
  });

  test('shows a phone icon on a thread whose agent used funny_device, and opens the Device dock', () => {
    useDeviceUsageStore.setState({ usedBy: {} });
    resetWorkbenchControllerForTests();
    const detach = enableWorkbench(['device']);
    attachWorkbenchDock(memoryWorkbenchDock().dock);
    const onSelect = vi.fn();
    renderWithProviders(
      <ThreadItem
        thread={makeThread({ id: 't-7', projectId: 'p-1', isScratch: false, status: 'idle' })}
        projectPath="/repo"
        isSelected={false}
        onSelect={onSelect}
      />,
    );

    // Another MCP server's tool, or the desktop's, is not the device.
    act(() => noteDeviceToolCall('t-7', 'mcp__funny_desktop__desktop_screenshot'));
    expect(screen.queryByTestId('thread-device-open-t-7')).not.toBeInTheDocument();

    // Asking which devices there are uses none.
    act(() => {
      noteDeviceToolCall('t-7', 'mcp__funny_device__device_list');
      noteDeviceToolCall('t-7', 'mcp__funny_device__device_status');
    });
    expect(screen.queryByTestId('thread-device-open-t-7')).not.toBeInTheDocument();

    act(() => noteDeviceToolCall('t-7', 'mcp__funny_device__device_act'));
    fireEvent.click(screen.getByTestId('thread-device-open-t-7'));
    expect(isToolOpen('device')).toBe(true);
    expect(onSelect).toHaveBeenCalled();

    act(() => noteDeviceToolCall('t-7', 'mcp__funny_device__device_stop'));
    expect(screen.queryByTestId('thread-device-open-t-7')).not.toBeInTheDocument();
    detach();
    resetWorkbenchControllerForTests();
  });

  test('shows no phone icon on a sandbox thread: its Android is not in the Device dock', () => {
    useDeviceUsageStore.setState({ usedBy: {} });
    renderWithProviders(
      <ThreadItem
        thread={makeThread({ id: 't-8', projectId: 'p-1', runtime: 'sandbox', status: 'idle' })}
        projectPath="/repo"
        isSelected={false}
        onSelect={vi.fn()}
      />,
    );
    act(() => noteDeviceToolCall('t-8', 'mcp__funny_device__device_act'));
    expect(screen.queryByTestId('thread-device-open-t-8')).not.toBeInTheDocument();
  });

  describe('a factory thread whose run works outside the agent', () => {
    const run = (over: Partial<FactoryRun> = {}): FactoryRun =>
      buildFactoryRun({
        issueNumber: 225,
        prUrl: 'https://github.com/o/r/pull/359',
        state: 'waiting_ci',
        currentStep: 'ci',
        threadIds: ['t-factory'],
        startedAt: '2026-11-19T18:00:00.000Z',
        completedAt: null,
        source: 'manual',
        flowSteps: ['implement', 'pull-request', 'ci', 'merge'],
        ...over,
      });
    const seedActiveRuns = (runs: FactoryRun[]) =>
      getDataLayer().queryClient.setQueryData(activeFactoryRunsQuery().queryKey, runs);
    const renderThread = (over: Partial<Thread> = {}) =>
      renderWithProviders(
        <ThreadItem
          thread={makeThread({
            id: 't-factory',
            projectId: 'p1',
            isScratch: false,
            status: 'completed',
            source: 'factory',
            ...over,
          })}
          projectPath="/repo"
          isSelected={false}
          onSelect={vi.fn()}
          onArchive={vi.fn()}
          timeValue="2m"
        />,
      );
    const openMenu = () => fireEvent.click(screen.getByTestId('thread-item-more-t-factory'));

    test('shows it busy instead of the time, and offers to stop the run', async () => {
      seedActiveRuns([run()]);
      renderThread();

      expect(screen.getByTestId('thread-factory-activity-t-factory')).toHaveAttribute(
        'data-activity',
        'factory',
      );
      expect(screen.queryByText('2m')).not.toBeInTheDocument();

      openMenu();
      expect(await screen.findByTestId('thread-stop-factory-run-t-factory')).toBeInTheDocument();
      expect(screen.queryByText('sidebar.archive')).not.toBeInTheDocument();
    });

    test('a working run has the running dot, so the row does not show a spinner', () => {
      seedActiveRuns([run()]);
      renderThread();

      const glyph = screen.getByTestId('thread-factory-activity-t-factory').parentElement!;
      const dot = glyph.querySelector('.status-glyph-dot');
      expect(dot).not.toBeNull();
      expect(dot?.querySelector('[data-slot="status-dot"]')).toHaveClass('bg-thread-dot-running');
    });

    // A dot that blinks out of view makes the browser draw a frame of the whole
    // page each time. `content-visibility` stops the animations inside an
    // element that is out of view, never the element's own.
    test('the blink is inside an element the browser skips out of view', () => {
      seedActiveRuns([run()]);
      renderThread();

      const glyph = screen.getByTestId('thread-factory-activity-t-factory').parentElement!;
      const blinking = glyph.querySelector('.status-glyph-blink');
      expect(blinking).not.toBeNull();
      expect(blinking?.parentElement).toHaveClass('status-glyph-dot', '[content-visibility:auto]');
      expect(blinking).not.toHaveClass('[content-visibility:auto]');
    });

    // The dot list hides `.status-glyph-icon` with a rule in the base layer. A
    // display utility on that element wins over it, and the spinner then shows
    // beside the dot.
    test('the spinner the row hides carries no display class of its own', () => {
      seedActiveRuns([run()]);
      renderThread();

      const icon = screen.getByTestId('thread-factory-activity-t-factory');
      expect(icon).toHaveClass('status-glyph-icon');
      expect(icon.className).not.toMatch(/(^|\s)(inline-)?(flex|block|grid)(\s|$)/);
      expect(icon.querySelector('[data-slot="spinner"]')).not.toBeNull();
    });

    test('a run waiting for the member asks for attention and can be archived', async () => {
      seedActiveRuns([run({ state: 'waiting_human', currentStep: null })]);
      renderThread();

      expect(screen.getByTestId('thread-factory-activity-t-factory')).toHaveAttribute(
        'data-activity',
        'factory-attention',
      );
      openMenu();
      expect(await screen.findByText('sidebar.archive')).toBeInTheDocument();
      expect(screen.queryByTestId('thread-stop-factory-run-t-factory')).not.toBeInTheDocument();
    });

    test('a run whose pipeline stopped on an error shows the error icon, with the time in its words', () => {
      seedActiveRuns([run({ state: 'waiting_human', failureReason: 'wait_ci[ci] failed' })]);
      renderThread();

      expect(screen.getByTestId('thread-factory-activity-t-factory')).toHaveAttribute(
        'data-activity',
        'factory-failed',
      );
      expect(screen.getByTestId('thread-rest-t-factory')).toHaveTextContent(/ · 2m$/);
    });

    test('a run stopped after a failure keeps the error icon, not a done check', () => {
      seedActiveRuns([
        run({
          state: 'stopped',
          currentStep: 'regression-proof',
          failureReason: 'Regression proof failed: Tests fail on the head commit',
          completedAt: '2026-11-19T19:00:00.000Z',
        }),
      ]);
      renderThread();

      expect(screen.getByTestId('thread-factory-activity-t-factory')).toHaveAttribute(
        'data-activity',
        'factory-failed',
      );
    });

    test('a run stopped without an error reads as ended', () => {
      seedActiveRuns([run({ state: 'stopped', completedAt: '2026-11-19T19:00:00.000Z' })]);
      renderThread();

      expect(screen.getByTestId('thread-factory-activity-t-factory')).toHaveAttribute(
        'data-activity',
        'factory-ended',
      );
      expect(screen.queryByText('2m')).not.toBeInTheDocument();
    });

    test('a thread whose agent is running keeps its own status', () => {
      seedActiveRuns([run({ state: 'fixing' })]);
      renderThread({ status: 'running' });
      expect(screen.queryByTestId('thread-factory-activity-t-factory')).not.toBeInTheDocument();
    });

    test('a thread that is not a factory thread never reads the runs', () => {
      seedActiveRuns([run()]);
      renderThread({ source: 'web' });
      expect(screen.queryByTestId('thread-factory-activity-t-factory')).not.toBeInTheDocument();
      expect(screen.getByText('2m')).toBeInTheDocument();
    });
  });
  describe('background activity', () => {
    test('a running job and a pending watcher each show their own icon with no border, in the row below the title', () => {
      seedBackgroundActivity({
        jobs: [buildJob({ id: 'j1', threadId: 'scratch-1', status: 'running' })],
        watchers: [buildWatcher({ id: 'w1', threadId: 'scratch-1', status: 'pending' })],
      });
      renderWithProviders(
        <ThreadItem
          thread={makeThread({ status: 'idle' })}
          projectPath=""
          isSelected={false}
          onSelect={vi.fn()}
          onPin={vi.fn()}
        />,
      );

      const row = screen.getByTestId('thread-item-scratch-1');
      const job = screen.getByTestId('thread-job-indicator-scratch-1');
      const watcher = screen.getByTestId('thread-watcher-indicator-scratch-1');
      // Inside the row, on the line below the title, not beside the status pin.
      expect(row).toContainElement(job);
      expect(row).toContainElement(watcher);
      const title = screen.getByText('Try a regex');
      expect(title.compareDocumentPosition(job) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(job.querySelector('svg')?.getAttribute('class')).not.toBe(
        watcher.querySelector('svg')?.getAttribute('class'),
      );
      // Bare icons, not outlined chips, at the size of the row's other icons.
      for (const icon of [job, watcher]) {
        expect(icon).not.toHaveClass('border');
        expect(icon.querySelector('svg')).toHaveClass('icon-sm');
      }
      act(() => seedBackgroundActivity({}));
    });

    test('several running jobs show ×n, and a click lists them without opening the thread', async () => {
      seedBackgroundActivity({
        jobs: [
          buildJob({ id: 'j1', threadId: 'scratch-1', status: 'running', command: 'bun dev' }),
          buildJob({ id: 'j2', threadId: 'scratch-1', status: 'running', command: 'bun test' }),
        ],
      });
      const onSelect = vi.fn();
      renderWithProviders(
        <ThreadItem
          thread={makeThread({ status: 'idle' })}
          projectPath=""
          isSelected={false}
          onSelect={onSelect}
        />,
      );

      expect(screen.getByTestId('thread-job-count-scratch-1')).toHaveTextContent('×2');
      expect(screen.queryByTestId('thread-job-tooltip-j1')).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId('thread-job-indicator-scratch-1'));

      expect(await screen.findByTestId('thread-job-tooltip-j1')).toBeInTheDocument();
      expect(screen.getByTestId('thread-job-tooltip-j2')).toBeInTheDocument();
      expect(onSelect).not.toHaveBeenCalled();
      act(() => seedBackgroundActivity({}));
    });

    test('a click on a listed job opens its output in the terminal panel', async () => {
      seedBackgroundActivity({
        jobs: [
          buildJob({
            id: 'j1',
            threadId: 'scratch-1',
            status: 'running',
            label: 'check test',
            command: 'bun test',
          }),
        ],
      });
      useProjectStore.setState({ selectedProjectId: 'p-terminal' });
      const onSelect = vi.fn();
      renderWithProviders(
        <ThreadItem
          thread={makeThread({ status: 'idle' })}
          projectPath=""
          isSelected={false}
          onSelect={onSelect}
        />,
      );

      fireEvent.click(screen.getByTestId('thread-job-indicator-scratch-1'));
      fireEvent.click(await screen.findByTestId('thread-job-tooltip-j1'));

      const tab = useTerminalStore.getState().tabs.find((t) => t.jobId === 'j1');
      expect(tab).toMatchObject({
        type: 'job-log',
        projectId: 'p-terminal',
        label: 'job: check test',
      });
      expect(useTerminalStore.getState().panelVisibleByProject['p-terminal']).toBe(true);
      await waitFor(() =>
        expect(screen.queryByTestId('thread-job-tooltip-j1')).not.toBeInTheDocument(),
      );
      expect(onSelect).not.toHaveBeenCalled();

      act(() => {
        if (tab) useTerminalStore.getState().removeTab(tab.id);
        useProjectStore.setState({ selectedProjectId: null });
        seedBackgroundActivity({});
      });
    });

    test('a single running job shows no count', () => {
      seedBackgroundActivity({
        jobs: [buildJob({ id: 'j1', threadId: 'scratch-1', status: 'running' })],
      });
      renderWithProviders(
        <ThreadItem thread={makeThread()} projectPath="" isSelected={false} onSelect={vi.fn()} />,
      );

      expect(screen.getByTestId('thread-job-indicator-scratch-1')).toBeInTheDocument();
      expect(screen.queryByTestId('thread-job-count-scratch-1')).not.toBeInTheDocument();
      act(() => seedBackgroundActivity({}));
    });

    test('shows nothing without running jobs or pending watchers', () => {
      seedBackgroundActivity({
        jobs: [buildJob({ id: 'j1', threadId: 'scratch-1', status: 'exited' })],
      });
      renderWithProviders(
        <ThreadItem thread={makeThread()} projectPath="" isSelected={false} onSelect={vi.fn()} />,
      );

      expect(screen.queryByTestId('thread-job-indicator-scratch-1')).not.toBeInTheDocument();
      expect(screen.queryByTestId('thread-watcher-indicator-scratch-1')).not.toBeInTheDocument();
      act(() => seedBackgroundActivity({}));
    });
  });
});
