import { describe, test, expect, beforeEach, vi, mock } from 'bun:test';

const { mockSelectProject, mockInvalidateSelectThread, mockClearThreadSelection, mockProjects } =
  (() => {
    const mockProjects: Array<{ id: string; needsSetup?: boolean }> = [];
    return {
      mockSelectProject: vi.fn(),
      mockInvalidateSelectThread: vi.fn(),
      mockClearThreadSelection: vi.fn(),
      mockProjects,
    };
  })();

mock.module('@/stores/project-store', () => ({
  useProjectStore: {
    getState: () => ({ selectProject: mockSelectProject, projects: mockProjects }),
  },
}));

// The listener ui-store registers at import, so a test can fire it.
interface ThreadSelectHook {
  listener: ((threadId: string | null) => void) | null;
}

const threadSelect = ((): ThreadSelectHook => ({ listener: null }))();

mock.module('@/stores/thread-store-internals', () => ({
  invalidateSelectThread: mockInvalidateSelectThread,
  clearThreadSelection: mockClearThreadSelection,
  setThreadSelectListener: (fn: (threadId: string | null) => void) => {
    threadSelect.listener = fn;
  },
}));

import { buildProject, seedProjects } from '@/data/projects/testing';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';
import { isThreadUnread, useThreadReadStore } from '@/stores/thread-read-store';

// Imported after the mocks: ui-store registers its thread-select listener at
// import time, and bun's mock.module is not hoisted.
const { useUIStore, readOpenPanels } = await import('@/stores/ui-store');

describe('useUIStore', () => {
  beforeEach(() => {
    mockProjects.length = 0;
    localStorage.clear();
    // Reset the store to its initial state
    useUIStore.setState({
      openPanels: {},
      reviewPaneWidth: 28,
      reviewSubTab: 'changes',
      reviewSubTabByPanel: { review: 'changes', github: 'prs' },
      settingsOpen: false,
      activeSettingsPage: null,
      newThreadProjectId: null,
      newThreadIdleOnly: false,
      newThreadBaseBranch: null,
      newThreadIsScratch: false,
      allThreadsProjectId: null,
      automationInboxOpen: false,
      addProjectOpen: false,
      analyticsOpen: false,
      testRunnerOpen: false,
      generalSettingsOpen: false,
      commandPaletteOpen: false,
      fileSearchOpen: false,
      textSearchOpen: false,
      keyboardShortcutsOpen: false,
      kanbanContext: null,
      newThreadIssueContext: null,
      composePrefillPrompt: null,
      designViewProjectId: null,
      designViewDesignId: null,
      activeDesignId: null,
      designsListProjectId: null,
    });
    // The reset above persists `openPanels`; start every test from an empty device.
    localStorage.clear();
    vi.clearAllMocks();
  });

  describe('initial state', () => {
    test('no right panel is open', () => {
      expect(useUIStore.getState().openPanels.right !== undefined).toBe(false);
    });

    test('settingsOpen is false', () => {
      expect(useUIStore.getState().settingsOpen).toBe(false);
    });

    test('activeSettingsPage is null', () => {
      expect(useUIStore.getState().activeSettingsPage).toBeNull();
    });

    test('newThreadProjectId is null', () => {
      expect(useUIStore.getState().newThreadProjectId).toBeNull();
    });

    test('newThreadIdleOnly is false', () => {
      expect(useUIStore.getState().newThreadIdleOnly).toBe(false);
    });

    test('allThreadsProjectId is null', () => {
      expect(useUIStore.getState().allThreadsProjectId).toBeNull();
    });

    test('automationInboxOpen is false', () => {
      expect(useUIStore.getState().automationInboxOpen).toBe(false);
    });

    test('addProjectOpen is false', () => {
      expect(useUIStore.getState().addProjectOpen).toBe(false);
    });

    test('analyticsOpen is false', () => {
      expect(useUIStore.getState().analyticsOpen).toBe(false);
    });
  });

  describe('review and GitHub panels', () => {
    test('each panel reopens on the sub-tab it last showed', () => {
      const ui = () => useUIStore.getState();
      ui().openPanel('review');
      ui().setReviewSubTab('stash');
      ui().openPanel('github');
      expect(ui().reviewSubTab).toBe('prs');
      ui().setReviewSubTab('issues');
      ui().togglePanel('review');
      expect(ui().openPanels.right).toBe('review');
      expect(ui().reviewSubTab).toBe('stash');
      ui().openPanel('github');
      expect(ui().reviewSubTab).toBe('issues');
    });

    test('choosing a sub-tab of the other group switches the open panel', () => {
      useUIStore.getState().openPanel('review');
      useUIStore.getState().setReviewSubTab('ci');
      expect(useUIStore.getState().openPanels.right).toBe('github');
      useUIStore.getState().setReviewSubTab('graph');
      expect(useUIStore.getState().openPanels.right).toBe('review');
    });

    test('a sub-tab chosen with another panel open leaves that panel alone', () => {
      useUIStore.getState().openPanel('activity');
      useUIStore.getState().setReviewSubTab('prs');
      expect(useUIStore.getState().openPanels.right).toBe('activity');
    });

    test('openReviewTab opens the panel that holds the tab, on that tab', () => {
      useUIStore.getState().openReviewTab('worktrees');
      expect(useUIStore.getState().openPanels.right).toBe('review');
      expect(useUIStore.getState().reviewSubTab).toBe('worktrees');
      useUIStore.getState().closeRightPanel();
      useUIStore.getState().openReviewTab('prs');
      expect(useUIStore.getState().openPanels.right).toBe('github');
      expect(useUIStore.getState().reviewSubTab).toBe('prs');
    });
  });

  describe('openPanel / closeRightPanel', () => {
    test('opens review pane', () => {
      useUIStore.getState().openPanel('review');
      expect(useUIStore.getState().openPanels.right !== undefined).toBe(true);
    });

    test('closes review pane', () => {
      useUIStore.setState({ openPanels: { right: 'review' } });
      useUIStore.getState().closeRightPanel();
      expect(useUIStore.getState().openPanels.right !== undefined).toBe(false);
    });

    test('toggling multiple times works correctly', () => {
      useUIStore.getState().openPanel('review');
      expect(useUIStore.getState().openPanels.right !== undefined).toBe(true);
      useUIStore.getState().closeRightPanel();
      expect(useUIStore.getState().openPanels.right !== undefined).toBe(false);
      useUIStore.getState().openPanel('review');
      expect(useUIStore.getState().openPanels.right !== undefined).toBe(true);
    });
  });

  describe('setSettingsOpen', () => {
    test('opening settings, a dialog, leaves the view under it', () => {
      useUIStore.setState({ automationInboxOpen: true, addProjectOpen: true });
      useUIStore.getState().setSettingsOpen(true);
      expect(useUIStore.getState().settingsOpen).toBe(true);
      expect(useUIStore.getState().automationInboxOpen).toBe(true);
      expect(useUIStore.getState().addProjectOpen).toBe(true);
    });

    test('closing settings clears activeSettingsPage', () => {
      useUIStore.setState({ settingsOpen: true, activeSettingsPage: 'users' });
      useUIStore.getState().setSettingsOpen(false);
      expect(useUIStore.getState().settingsOpen).toBe(false);
      expect(useUIStore.getState().activeSettingsPage).toBeNull();
    });

    test('opening settings preserves existing activeSettingsPage', () => {
      useUIStore.setState({ activeSettingsPage: 'profile' });
      useUIStore.getState().setSettingsOpen(true);
      expect(useUIStore.getState().settingsOpen).toBe(true);
      // activeSettingsPage is not explicitly set in the open path, so it keeps existing value
      expect(useUIStore.getState().activeSettingsPage).toBe('profile');
    });
  });

  describe('setActiveSettingsPage', () => {
    test('sets the active settings page', () => {
      useUIStore.getState().setActiveSettingsPage('profile');
      expect(useUIStore.getState().activeSettingsPage).toBe('profile');
    });

    test('clears the active settings page with null', () => {
      useUIStore.setState({ activeSettingsPage: 'profile' });
      useUIStore.getState().setActiveSettingsPage(null);
      expect(useUIStore.getState().activeSettingsPage).toBeNull();
    });
  });

  describe('startNewThread', () => {
    test('sets projectId and clears other panels', () => {
      useUIStore.setState({
        allThreadsProjectId: '__all__',
        automationInboxOpen: true,
        addProjectOpen: true,
      });
      useUIStore.getState().startNewThread('project-1');

      const state = useUIStore.getState();
      expect(state.newThreadProjectId).toBe('project-1');
      expect(state.newThreadIdleOnly).toBe(false);
      expect(state.newThreadBaseBranch).toBeNull();
      expect(state.allThreadsProjectId).toBeNull();
      expect(state.automationInboxOpen).toBe(false);
      expect(state.addProjectOpen).toBe(false);
    });

    test('keeps the open right panel', () => {
      useUIStore.setState({ openPanels: { right: 'review' } });
      useUIStore.getState().startNewThread('project-1');
      expect(useUIStore.getState().openPanels).toEqual({ right: 'review' });
    });

    test('bumps the compose id so the compose form remounts even on the same route', () => {
      const before = useUIStore.getState().newThreadComposeId;
      useUIStore.getState().startNewThread('project-1');
      useUIStore.getState().startNewThread('project-1');
      expect(useUIStore.getState().newThreadComposeId).toBe(before + 2);
      useUIStore.getState().startNewScratchThread();
      expect(useUIStore.getState().newThreadComposeId).toBe(before + 3);
    });

    test('calls selectProject with the project id', () => {
      useUIStore.getState().startNewThread('project-1');
      expect(mockSelectProject).toHaveBeenCalledWith('project-1');
    });

    test('calls invalidateSelectThread', () => {
      useUIStore.getState().startNewThread('project-1');
      expect(mockInvalidateSelectThread).toHaveBeenCalled();
    });

    test('clears thread selection via thread-store internals', () => {
      useUIStore.getState().startNewThread('project-1');
      expect(mockClearThreadSelection).toHaveBeenCalled();
    });

    test('sets idleOnly when passed true', () => {
      useUIStore.getState().startNewThread('project-1', true);
      expect(useUIStore.getState().newThreadIdleOnly).toBe(true);
    });

    test('sets a preselected base branch when provided', () => {
      useUIStore.getState().startNewThread('project-1', false, 'feature/pr-branch');
      expect(useUIStore.getState().newThreadBaseBranch).toBe('feature/pr-branch');
    });

    test('defaults idleOnly to false when not passed', () => {
      useUIStore.getState().startNewThread('project-1');
      expect(useUIStore.getState().newThreadIdleOnly).toBe(false);
    });
  });

  describe('cancelNewThread', () => {
    test('resets newThreadProjectId to null', () => {
      useUIStore.setState({ newThreadProjectId: 'project-1' });
      useUIStore.getState().cancelNewThread();
      expect(useUIStore.getState().newThreadProjectId).toBeNull();
    });

    test('resets newThreadIdleOnly to false', () => {
      useUIStore.setState({
        newThreadProjectId: 'project-1',
        newThreadIdleOnly: true,
        newThreadBaseBranch: 'feature/pr-branch',
      });
      useUIStore.getState().cancelNewThread();
      expect(useUIStore.getState().newThreadIdleOnly).toBe(false);
      expect(useUIStore.getState().newThreadBaseBranch).toBeNull();
    });
  });

  describe('closeAllThreads', () => {
    test('clears allThreadsProjectId', () => {
      useUIStore.setState({ allThreadsProjectId: '__all__' });
      useUIStore.getState().closeAllThreads();
      expect(useUIStore.getState().allThreadsProjectId).toBeNull();
    });
  });

  describe('setAutomationInboxOpen', () => {
    test('opening closes other panels', () => {
      useUIStore.setState({
        openPanels: { right: 'review' },
        settingsOpen: true,
        activeSettingsPage: 'profile',
        allThreadsProjectId: '__all__',
        addProjectOpen: true,
      });
      useUIStore.getState().setAutomationInboxOpen(true);

      const state = useUIStore.getState();
      expect(state.automationInboxOpen).toBe(true);
      expect(state.openPanels.right !== undefined).toBe(false);
      expect(state.settingsOpen).toBe(false);
      expect(state.activeSettingsPage).toBeNull();
      expect(state.allThreadsProjectId).toBeNull();
      expect(state.addProjectOpen).toBe(false);
    });

    test('opening calls invalidateSelectThread', () => {
      useUIStore.getState().setAutomationInboxOpen(true);
      expect(mockInvalidateSelectThread).toHaveBeenCalled();
    });

    test('opening clears thread selection', () => {
      useUIStore.getState().setAutomationInboxOpen(true);
      expect(mockClearThreadSelection).toHaveBeenCalled();
    });

    test('closing only sets automationInboxOpen to false', () => {
      useUIStore.setState({
        automationInboxOpen: true,
        openPanels: { right: 'review' },
        settingsOpen: true,
      });
      useUIStore.getState().setAutomationInboxOpen(false);
      expect(useUIStore.getState().automationInboxOpen).toBe(false);
      // Other state should remain unchanged
      expect(useUIStore.getState().openPanels.right !== undefined).toBe(true);
      expect(useUIStore.getState().settingsOpen).toBe(true);
    });

    test('closing does not call invalidateSelectThread', () => {
      useUIStore.getState().setAutomationInboxOpen(false);
      expect(mockInvalidateSelectThread).not.toHaveBeenCalled();
    });
  });

  describe('setAddProjectOpen', () => {
    test('opening closes other panels', () => {
      useUIStore.setState({
        settingsOpen: true,
        automationInboxOpen: true,
        allThreadsProjectId: '__all__',
        newThreadProjectId: 'project-2',
      });
      useUIStore.getState().setAddProjectOpen(true);

      const state = useUIStore.getState();
      expect(state.addProjectOpen).toBe(true);
      expect(state.settingsOpen).toBe(false);
      expect(state.automationInboxOpen).toBe(false);
      expect(state.allThreadsProjectId).toBeNull();
      expect(state.newThreadProjectId).toBeNull();
    });

    test('opening calls invalidateSelectThread', () => {
      useUIStore.getState().setAddProjectOpen(true);
      expect(mockInvalidateSelectThread).toHaveBeenCalled();
    });

    test('opening clears thread selection', () => {
      useUIStore.getState().setAddProjectOpen(true);
      expect(mockClearThreadSelection).toHaveBeenCalled();
    });

    test('closing only sets addProjectOpen to false', () => {
      useUIStore.setState({ addProjectOpen: true, settingsOpen: true });
      useUIStore.getState().setAddProjectOpen(false);
      expect(useUIStore.getState().addProjectOpen).toBe(false);
      expect(useUIStore.getState().settingsOpen).toBe(true);
    });

    test('closing does not call invalidateSelectThread', () => {
      useUIStore.getState().setAddProjectOpen(false);
      expect(mockInvalidateSelectThread).not.toHaveBeenCalled();
    });
  });

  describe('showGlobalSearch', () => {
    test('sets allThreadsProjectId to __all__', () => {
      useUIStore.getState().showGlobalSearch();
      expect(useUIStore.getState().allThreadsProjectId).toBe('__all__');
    });

    test('clears other panels', () => {
      useUIStore.setState({
        newThreadProjectId: 'project-1',
        automationInboxOpen: true,
        addProjectOpen: true,
        settingsOpen: true,
        analyticsOpen: true,
      });
      useUIStore.getState().showGlobalSearch();

      const state = useUIStore.getState();
      expect(state.newThreadProjectId).toBeNull();
      expect(state.automationInboxOpen).toBe(false);
      expect(state.addProjectOpen).toBe(false);
      expect(state.settingsOpen).toBe(false);
      expect(state.analyticsOpen).toBe(false);
    });

    test('calls invalidateSelectThread', () => {
      useUIStore.getState().showGlobalSearch();
      expect(mockInvalidateSelectThread).toHaveBeenCalled();
    });

    test('clears thread selection', () => {
      useUIStore.getState().showGlobalSearch();
      expect(mockClearThreadSelection).toHaveBeenCalled();
    });
  });

  describe('setAnalyticsOpen', () => {
    test('opening closes other panels', () => {
      useUIStore.setState({
        openPanels: { right: 'review' },
        settingsOpen: true,
        activeSettingsPage: 'users',
        allThreadsProjectId: '__all__',
        addProjectOpen: true,
        automationInboxOpen: true,
      });
      useUIStore.getState().setAnalyticsOpen(true);

      const state = useUIStore.getState();
      expect(state.analyticsOpen).toBe(true);
      expect(state.openPanels.right !== undefined).toBe(false);
      expect(state.settingsOpen).toBe(false);
      expect(state.activeSettingsPage).toBeNull();
      expect(state.allThreadsProjectId).toBeNull();
      expect(state.addProjectOpen).toBe(false);
      expect(state.automationInboxOpen).toBe(false);
    });

    test('artifacts and analytics are never open together', () => {
      useUIStore.getState().setAnalyticsOpen(true);
      useUIStore.getState().setArtifactsOpen(true);
      expect(useUIStore.getState().artifactsOpen).toBe(true);
      expect(useUIStore.getState().analyticsOpen).toBe(false);

      useUIStore.getState().setAnalyticsOpen(true);
      expect(useUIStore.getState().artifactsOpen).toBe(false);
    });

    test('opening calls invalidateSelectThread', () => {
      useUIStore.getState().setAnalyticsOpen(true);
      expect(mockInvalidateSelectThread).toHaveBeenCalled();
    });

    test('opening clears thread selection', () => {
      useUIStore.getState().setAnalyticsOpen(true);
      expect(mockClearThreadSelection).toHaveBeenCalled();
    });

    test('closing only sets analyticsOpen to false', () => {
      useUIStore.setState({ analyticsOpen: true, openPanels: { right: 'review' } });
      useUIStore.getState().setAnalyticsOpen(false);
      expect(useUIStore.getState().analyticsOpen).toBe(false);
      expect(useUIStore.getState().openPanels.right !== undefined).toBe(true);
    });

    test('closing does not call invalidateSelectThread', () => {
      useUIStore.getState().setAnalyticsOpen(false);
      expect(mockInvalidateSelectThread).not.toHaveBeenCalled();
    });
  });

  describe('panel mutual exclusivity', () => {
    test('opening settings then automation inbox closes settings', () => {
      useUIStore.getState().setSettingsOpen(true);
      expect(useUIStore.getState().settingsOpen).toBe(true);

      useUIStore.getState().setAutomationInboxOpen(true);
      expect(useUIStore.getState().automationInboxOpen).toBe(true);
      expect(useUIStore.getState().settingsOpen).toBe(false);
    });

    test('opening addProject then analytics closes addProject', () => {
      useUIStore.getState().setAddProjectOpen(true);
      expect(useUIStore.getState().addProjectOpen).toBe(true);

      useUIStore.getState().setAnalyticsOpen(true);
      expect(useUIStore.getState().analyticsOpen).toBe(true);
      expect(useUIStore.getState().addProjectOpen).toBe(false);
    });

    test('startNewThread then showGlobalSearch clears newThreadProjectId', () => {
      useUIStore.getState().startNewThread('project-1');
      expect(useUIStore.getState().newThreadProjectId).toBe('project-1');

      useUIStore.getState().showGlobalSearch();
      expect(useUIStore.getState().newThreadProjectId).toBeNull();
      expect(useUIStore.getState().allThreadsProjectId).toBe('__all__');
    });
  });

  describe('selecting a thread', () => {
    test('ends the compose: no compose flag outlives it', () => {
      const onThreadSelected = threadSelect.listener;
      expect(onThreadSelected).toBeTypeOf('function');

      useUIStore.getState().startNewScratchThread();
      useUIStore.setState({ newThreadIdleOnly: true });
      onThreadSelected!('t1');

      expect(useUIStore.getState()).toMatchObject({
        newThreadIsScratch: false,
        newThreadIdleOnly: false,
        newThreadProjectId: null,
        newThreadBaseBranch: null,
      });
    });
  });

  describe('clearing the selection', () => {
    test('does not end a compose that just started', () => {
      useUIStore.getState().startNewScratchThread();
      useUIStore.setState({ newThreadIdleOnly: true });
      threadSelect.listener!(null);

      expect(useUIStore.getState()).toMatchObject({
        newThreadIsScratch: true,
        newThreadIdleOnly: true,
      });
    });
  });

  describe('startNewScratchThread', () => {
    test('enters scratch compose mode and clears project selection', () => {
      useUIStore.getState().startNewScratchThread();

      const state = useUIStore.getState();
      expect(state.newThreadIsScratch).toBe(true);
      expect(state.newThreadProjectId).toBeNull();
      expect(mockSelectProject).toHaveBeenCalledWith(null);
      expect(mockClearThreadSelection).toHaveBeenCalled();
    });
  });

  describe('startNewThread guards', () => {
    test('does not open compose when project needs setup', () => {
      seedProjects([buildProject({ id: 'p-setup', needsSetup: true })]);

      useUIStore.getState().startNewThread('p-setup');

      expect(useUIStore.getState().newThreadProjectId).toBeNull();
      expect(mockSelectProject).not.toHaveBeenCalled();
    });
  });

  describe('cancelNewThread scratch + issue context', () => {
    test('clears scratch and issue context flags', () => {
      useUIStore.setState({
        newThreadProjectId: 'p1',
        newThreadIsScratch: true,
        newThreadIssueContext: { prompt: 'fix', branchName: 'fix-1', title: 'Fix' },
      });

      useUIStore.getState().cancelNewThread();

      const state = useUIStore.getState();
      expect(state.newThreadIsScratch).toBe(false);
      expect(state.newThreadIssueContext).toBeNull();
    });
  });

  describe('review pane layout', () => {
    test('setReviewPaneWidth clamps to min/max and persists', () => {
      useUIStore.getState().setReviewPaneWidth(5);
      expect(useUIStore.getState().reviewPaneWidth).toBe(20);

      useUIStore.getState().setReviewPaneWidth(999);
      expect(useUIStore.getState().reviewPaneWidth).toBe(70);
      expect(localStorage.getItem('review_pane_width')).toBe('70');
    });

    test('openPanel replaces the panel open in its location', () => {
      useUIStore.getState().openPanel('review');
      useUIStore.getState().openPanel('comments');
      expect(useUIStore.getState().openPanels).toEqual({ right: 'comments' });
    });

    test('togglePanel closes the open panel and opens another one', () => {
      useUIStore.getState().togglePanel('activity');
      expect(useUIStore.getState().openPanels.right).toBe('activity');
      useUIStore.getState().togglePanel('comments');
      expect(useUIStore.getState().openPanels.right).toBe('comments');
      useUIStore.getState().togglePanel('comments');
      expect(useUIStore.getState().openPanels.right).toBeUndefined();
    });

    test('every change of the open panels is persisted', () => {
      useUIStore.getState().openPanel('comments');
      expect(localStorage.getItem('tool_panels.open.right')).toBe('comments');
      useUIStore.getState().setAnalyticsOpen(true);
      expect(localStorage.getItem('tool_panels.open.right')).toBe('none');
    });

    test('readOpenPanels opens Activity when nothing is stored', () => {
      expect(readOpenPanels()).toEqual({ right: 'activity' });
    });

    test('readOpenPanels seeds from the keys written before tool panels', () => {
      localStorage.setItem('right_pane_open', 'true');
      localStorage.setItem('right_pane_tab', 'comments');
      expect(readOpenPanels()).toEqual({ right: 'comments' });
      localStorage.setItem('right_pane_open', 'false');
      expect(readOpenPanels()).toEqual({});
    });

    test('readOpenPanels prefers the new key and drops unknown panels', () => {
      localStorage.setItem('right_pane_open', 'true');
      localStorage.setItem('tool_panels.open.right', 'comments');
      expect(readOpenPanels()).toEqual({ right: 'comments' });
      localStorage.setItem('tool_panels.open.right', 'none');
      expect(readOpenPanels()).toEqual({});
    });

    test('setReviewSubTab persists valid tab', () => {
      useUIStore.getState().setReviewSubTab('stash');
      expect(useUIStore.getState().reviewSubTab).toBe('stash');
      expect(localStorage.getItem('review_sub_tab')).toBe('stash');
    });
  });

  describe('search + palette toggles', () => {
    test('opening command palette closes other search dialogs', () => {
      useUIStore.setState({ fileSearchOpen: true, textSearchOpen: true });
      useUIStore.getState().setCommandPaletteOpen(true);

      const state = useUIStore.getState();
      expect(state.commandPaletteOpen).toBe(true);
      expect(state.fileSearchOpen).toBe(false);
      expect(state.textSearchOpen).toBe(false);
    });

    test('toggleTextSearch opens and closes text search', () => {
      useUIStore.getState().toggleTextSearch();
      expect(useUIStore.getState().textSearchOpen).toBe(true);
      useUIStore.getState().toggleTextSearch();
      expect(useUIStore.getState().textSearchOpen).toBe(false);
    });

    test('setTextSearchState merges partial state', () => {
      useUIStore.getState().setTextSearchState({ query: 'auth middleware', regex: true });
      expect(useUIStore.getState().textSearchState.query).toBe('auth middleware');
      expect(useUIStore.getState().textSearchState.regex).toBe(true);
      expect(useUIStore.getState().textSearchState.caseSensitive).toBe(false);
    });
  });

  describe('secondary panels', () => {
    test('entering the grid clears analytics', () => {
      useUIStore.setState({ analyticsOpen: true });
      useUIStore.getState().enterGrid();
      expect(useUIStore.getState().analyticsOpen).toBe(false);
    });

    test('setGeneralSettingsOpen switches the dialog from project settings and keeps the panels', () => {
      useUIStore.setState({ settingsOpen: true, openPanels: { right: 'review' } });
      useUIStore.getState().setGeneralSettingsOpen(true);
      expect(useUIStore.getState().generalSettingsOpen).toBe(true);
      expect(useUIStore.getState().settingsOpen).toBe(false);
      expect(useUIStore.getState().openPanels.right !== undefined).toBe(true);
    });

    test('setTestRunnerOpen closes review pane and clears thread selection', () => {
      useUIStore.setState({ openPanels: { right: 'review' } });
      useUIStore.getState().setTestRunnerOpen(true);
      expect(useUIStore.getState().testRunnerOpen).toBe(true);
      expect(useUIStore.getState().openPanels.right !== undefined).toBe(false);
      expect(mockClearThreadSelection).toHaveBeenCalled();
    });
  });

  describe('design + kanban flows', () => {
    test('setDesignView stores design context and closes overlays', () => {
      useUIStore.setState({ settingsOpen: true });
      useUIStore.getState().setDesignView('p1', 'd1');

      const state = useUIStore.getState();
      expect(state.designViewProjectId).toBe('p1');
      expect(state.designViewDesignId).toBe('d1');
      expect(state.activeDesignId).toBe('d1');
      expect(state.settingsOpen).toBe(false);
    });

    test('closeDesignView clears design context', () => {
      useUIStore.setState({
        designViewProjectId: 'p1',
        designViewDesignId: 'd1',
        activeDesignId: 'd1',
      });
      useUIStore.getState().closeDesignView();
      expect(useUIStore.getState().designViewDesignId).toBeNull();
      expect(useUIStore.getState().activeDesignId).toBeNull();
    });

    test('setKanbanContext stores board context', () => {
      useUIStore.getState().setKanbanContext({ projectId: 'p1', viewMode: 'board' });
      expect(useUIStore.getState().kanbanContext).toEqual({ projectId: 'p1', viewMode: 'board' });
    });

    test('setKanbanContext with threadId + search seeds pendingThreadSearch', () => {
      useUIStore.getState().setKanbanContext({
        projectId: 'p1',
        search: '  foo  ',
        caseSensitive: true,
        threadId: 't1',
        viewMode: 'list',
      });
      expect(useUIStore.getState().pendingThreadSearch).toEqual({
        threadId: 't1',
        query: 'foo',
        caseSensitive: true,
      });
    });

    test('setKanbanContext with threadId but no search clears stale pendingThreadSearch', () => {
      useUIStore.setState({
        pendingThreadSearch: { threadId: 'old', query: 'stale', caseSensitive: false },
      });
      useUIStore.getState().setKanbanContext({ projectId: 'p1', threadId: 't2', search: '' });
      expect(useUIStore.getState().pendingThreadSearch).toBeNull();
    });

    test('setKanbanContext(null) leaves pendingThreadSearch untouched', () => {
      const pending = { threadId: 't1', query: 'foo', caseSensitive: false };
      useUIStore.setState({ pendingThreadSearch: pending });
      useUIStore.getState().setKanbanContext(null);
      expect(useUIStore.getState().pendingThreadSearch).toEqual(pending);
    });

    test('setPendingThreadSearch sets and clears', () => {
      useUIStore
        .getState()
        .setPendingThreadSearch({ threadId: 't1', query: 'q', caseSensitive: false });
      expect(useUIStore.getState().pendingThreadSearch).toEqual({
        threadId: 't1',
        query: 'q',
        caseSensitive: false,
      });
      useUIStore.getState().setPendingThreadSearch(null);
      expect(useUIStore.getState().pendingThreadSearch).toBeNull();
    });
  });

  describe('issue + compose helpers', () => {
    test('startNewThreadFromIssue sets issue context then opens compose', () => {
      const issue = { prompt: 'Fix bug', branchName: 'fix/bug', title: 'Bug' };
      useUIStore.getState().startNewThreadFromIssue('p1', issue);

      expect(useUIStore.getState().newThreadIssueContext).toEqual(issue);
      expect(useUIStore.getState().newThreadProjectId).toBe('p1');
    });

    test('setComposePrefillPrompt stores and clears prefill', () => {
      useUIStore.getState().setComposePrefillPrompt('from annotator');
      expect(useUIStore.getState().composePrefillPrompt).toBe('from annotator');
      useUIStore.getState().setComposePrefillPrompt(null);
      expect(useUIStore.getState().composePrefillPrompt).toBeNull();
    });
  });

  describe('settings navigation', () => {
    test('openPreferences opens the dialog on a Preferences page', () => {
      useUIStore.setState({ settingsOpen: true, activeSettingsPage: 'general' });
      useUIStore.getState().openPreferences('github');
      const s = useUIStore.getState();
      expect(s.generalSettingsOpen).toBe(true);
      expect(s.activePreferencesPage).toBe('github');
      expect(s.settingsOpen).toBe(false);
      expect(s.activeSettingsPage).toBeNull();
    });

    test('openProjectSettings selects the project and opens its page', () => {
      mockSelectProject.mockClear();
      useUIStore.getState().openProjectSettings('p9', 'automations');
      const s = useUIStore.getState();
      expect(mockSelectProject).toHaveBeenCalledWith('p9');
      expect(s.settingsOpen).toBe(true);
      expect(s.activeSettingsPage).toBe('automations');
      expect(s.generalSettingsOpen).toBe(false);
    });

    test('closeSettings closes either surface', () => {
      useUIStore.getState().openPreferences('general');
      useUIStore.getState().closeSettings();
      const s = useUIStore.getState();
      expect(s.generalSettingsOpen).toBe(false);
      expect(s.settingsOpen).toBe(false);
      expect(s.activePreferencesPage).toBeNull();
    });

    test('setTimelineVisible persists visibility flag', () => {
      useUIStore.getState().setTimelineVisible(true);
      expect(useUIStore.getState().timelineVisible).toBe(true);
      expect(localStorage.getItem('timeline_visible')).toBe('true');
    });
  });

  describe('grid selected thread', () => {
    test('setGridSelectedThreadId sets state and persists to localStorage', () => {
      useUIStore.getState().setGridSelectedThreadId('thread-7');
      expect(useUIStore.getState().gridSelectedThreadId).toBe('thread-7');
      expect(localStorage.getItem('funny:grid-selected-thread:v1')).toBe('thread-7');
    });

    // Regression: opening a thread in the grid selects its column but never
    // went through `selectThread`, so a finished thread kept its unread blue
    // dot instead of showing its status.
    test('selecting a grid column marks its thread read up to the row completedAt', () => {
      const completedAt = '2026-01-01T00:02:00.500Z';
      seedProjectThreads({ p1: [buildThread({ id: 't-grid', projectId: 'p1', completedAt })] });
      expect(isThreadUnread(useThreadReadStore.getState().readAt, 't-grid', completedAt)).toBe(
        true,
      );

      useUIStore.getState().setGridSelectedThreadId('t-grid');

      expect(isThreadUnread(useThreadReadStore.getState().readAt, 't-grid', completedAt)).toBe(
        false,
      );
    });

    test('setGridSelectedThreadId(null) clears state and removes the key', () => {
      useUIStore.getState().setGridSelectedThreadId('thread-7');
      useUIStore.getState().setGridSelectedThreadId(null);
      expect(useUIStore.getState().gridSelectedThreadId).toBeNull();
      expect(localStorage.getItem('funny:grid-selected-thread:v1')).toBeNull();
    });

    test('round-trips a new selection over an existing one', () => {
      useUIStore.getState().setGridSelectedThreadId('thread-a');
      useUIStore.getState().setGridSelectedThreadId('thread-b');
      expect(useUIStore.getState().gridSelectedThreadId).toBe('thread-b');
      expect(localStorage.getItem('funny:grid-selected-thread:v1')).toBe('thread-b');
    });
  });
});
