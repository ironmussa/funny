/**
 * The tool rail (openspec `tool-panels`, `composed-views`): one icon per
 * dock the active view accepts, from the catalog. The panel icons open,
 * switch and close the right panel; the browser toggle works on scratch
 * threads too. The views are in the global sidebar (AppSidebar.test.tsx).
 */

import { beforeEach, describe, expect, test, mock } from 'bun:test';

import type { Thread } from '@funny/shared';
import { fireEvent, screen } from '@testing-library/react';
import { useLocation } from 'react-router-dom';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import { ToolRail } from '@/components/tool-rail/ToolRail';
import { buildThreadWithMessages, withThreadIndex } from '@/data/threads/testing';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useFilesPanelStore } from '@/stores/files-panel-store';
import { useProjectStore } from '@/stores/project-store';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

import { renderWithProviders } from '../helpers/render';

function seedThread(thread: Partial<Thread>) {
  const full = buildThreadWithMessages({
    id: 't1',
    projectId: 'p1',
    status: 'idle',
    title: 'T',
    ...thread,
  });
  useThreadStore.setState(
    withThreadIndex({
      threadsById: { [full.id]: full },
      threadIdsByProject: full.isScratch ? {} : { p1: [full.id] },
      scratchThreadIds: full.isScratch ? [full.id] : [],
      activeThread: full,
    }),
  );
  useProjectStore.setState({ selectedProjectId: full.isScratch ? null : 'p1' });
}

function LocationProbe() {
  const { pathname, search } = useLocation();
  return <span data-testid="location">{pathname + search}</span>;
}

describe('ToolRail', () => {
  beforeEach(() => {
    useBrowserPanelStore.getState().reset();
    useUIStore.setState({
      openPanels: {},
      liveColumnsOpen: false,
      analyticsOpen: false,
      automationInboxOpen: false,
      testRunnerOpen: false,
    });
  });

  describe('tests', () => {
    const renderRail = (route: string) =>
      renderWithProviders(
        <>
          <ToolRail />
          <LocationProbe />
        </>,
        { threadId: 't1', route },
      );

    test('the icon opens them over the thread, and pressed again goes back to it', () => {
      seedThread({});
      renderRail('/projects/p1/threads/t1');
      fireEvent.click(screen.getByTestId('tool-rail-tests'));
      expect(useUIStore.getState().testRunnerOpen).toBe(true);
      expect(screen.getByTestId('location')).toHaveTextContent(
        '/projects/p1/threads/t1?panel=tests',
      );
      expect(screen.getByTestId('tool-rail-tests')).toHaveAttribute('aria-pressed', 'true');

      fireEvent.click(screen.getByTestId('tool-rail-tests'));
      expect(useUIStore.getState().testRunnerOpen).toBe(false);
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/projects\/p1\/threads\/t1$/);
      expect(screen.getByTestId('tool-rail-tests')).toHaveAttribute('aria-pressed', 'false');
    });

    test('need a project to run: disabled on a scratch thread', () => {
      seedThread({ id: 's1', projectId: '', isScratch: true });
      renderWithProviders(<ToolRail />, { threadId: 's1' });
      expect(screen.getByTestId('tool-rail-tests')).toBeDisabled();
    });
  });

  test('the files are their own dock: they stay open beside the right panel', () => {
    useFilesPanelStore.setState({ open: false });
    seedThread({});
    renderWithProviders(<ToolRail />, { threadId: 't1' });

    fireEvent.click(screen.getByTestId('tool-rail-files'));
    expect(useFilesPanelStore.getState().open).toBe(true);
    expect(useUIStore.getState().openPanels.right).toBeUndefined();
    expect(screen.getByTestId('tool-rail-files')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByTestId('tool-rail-review'));
    expect(useUIStore.getState().openPanels.right).toBe('review');
    expect(screen.getByTestId('tool-rail-files')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByTestId('tool-rail-files'));
    expect(useFilesPanelStore.getState().open).toBe(false);
  });

  test('opens and closes the right panel', () => {
    seedThread({});
    renderWithProviders(<ToolRail />, { threadId: 't1' });

    fireEvent.click(screen.getByTestId('tool-rail-review'));
    expect(useUIStore.getState().openPanels.right).toBe('review');

    fireEvent.click(screen.getByTestId('tool-rail-review'));
    expect(useUIStore.getState().openPanels.right).toBeUndefined();
  });

  test("the thread's comments and activity panels have no rail icon: its ⋮ menu opens them", () => {
    seedThread({ commentCount: 3 });
    renderWithProviders(<ToolRail />, { threadId: 't1' });
    expect(screen.queryByTestId('tool-rail-comments')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tool-rail-activity')).not.toBeInTheDocument();
  });

  test('toggles the browser panel', () => {
    seedThread({});
    renderWithProviders(<ToolRail />, { threadId: 't1' });
    const button = screen.getByTestId('tool-rail-browser');
    fireEvent.click(button);
    expect(useBrowserPanelStore.getState().open).toBe(true);
    fireEvent.click(button);
    expect(useBrowserPanelStore.getState().open).toBe(false);
  });

  test('the rail has no startup commands icon', () => {
    seedThread({});
    renderWithProviders(<ToolRail />, { threadId: 't1' });
    expect(screen.queryByTestId('tool-rail-startup-commands')).not.toBeInTheDocument();
  });

  test('a scratch thread keeps every icon, with review, files and terminal disabled', () => {
    seedThread({ id: 's1', projectId: '', isScratch: true });
    renderWithProviders(<ToolRail />, { threadId: 's1' });
    expect(screen.getByTestId('tool-rail-browser')).toBeEnabled();
    // Disabled, not removed: the rail has the same icons for every thread.
    for (const id of ['review', 'files', 'terminal']) {
      expect(screen.getByTestId(`tool-rail-${id}`)).toBeDisabled();
    }
  });

  test('a thread still setting up keeps the rail, with its tools disabled', () => {
    seedThread({ status: 'setting_up' });
    renderWithProviders(<ToolRail />, { threadId: 't1' });
    for (const id of ['review', 'files', 'terminal', 'browser']) {
      expect(screen.getByTestId(`tool-rail-${id}`)).toBeDisabled();
    }
  });

  test('with nothing to act on, the dock icons stay, disabled', () => {
    seedThread({});
    renderWithProviders(<ToolRail viewsOnly />, { threadId: 't1' });
    for (const id of ['review', 'files', 'terminal', 'browser']) {
      expect(screen.getByTestId(`tool-rail-${id}`)).toBeDisabled();
    }
  });

  // openspec `composed-views`: the dock icons follow the active view.
  test('in the factory view the rail offers its docks', () => {
    seedThread({});
    renderWithProviders(<ToolRail />, {
      threadId: 't1',
      route: '/projects/p1/threads/t1?left=factory',
    });
    for (const id of ['review', 'files', 'terminal', 'browser']) {
      expect(screen.getByTestId(`tool-rail-${id}`)).toBeInTheDocument();
    }
    expect(screen.queryByTestId('tool-rail-tests')).not.toBeInTheDocument();
  });

  test('inbox, kanban and factory offer the same dock icons', () => {
    const icons = (route: string) => {
      seedThread({});
      const { unmount } = renderWithProviders(<ToolRail />, { threadId: 't1', route });
      const ids = screen
        .getAllByRole('button')
        .map((b) => b.getAttribute('data-testid'))
        .filter((id) =>
          ['review', 'files', 'terminal', 'browser'].some((d) => id === `tool-rail-${d}`),
        );
      unmount();
      return ids;
    };
    const factory = icons('/projects/p1/threads/t1?left=factory');
    expect(factory).toEqual([
      'tool-rail-review',
      'tool-rail-files',
      'tool-rail-terminal',
      'tool-rail-browser',
    ]);
    expect(icons('/projects/p1/threads/t1?left=kanban')).toEqual(factory);
    expect(icons('/projects/p1/threads/t1?left=inbox')).toEqual(factory);
  });

  test('a single view shows no dock icon and no view icon', () => {
    seedThread({});
    useUIStore.setState({ analyticsOpen: true });
    renderWithProviders(<ToolRail viewsOnly />, { threadId: 't1' });
    for (const id of ['review', 'files', 'terminal', 'browser']) {
      expect(screen.queryByTestId(`tool-rail-${id}`)).not.toBeInTheDocument();
    }
    expect(screen.queryByTestId('tool-rail-threads')).not.toBeInTheDocument();
  });
});
