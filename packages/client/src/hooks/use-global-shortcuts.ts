import type { Thread } from '@funny/shared';
import { useEffect, useRef } from 'react';
import { type NavigateFunction, useNavigate } from 'react-router-dom';

import { showThreadInGrid } from '@/components/live-columns/grid-thread-opener';
import { terminalRegistry } from '@/components/terminal/xterm-utils';
import { toggleTool, toggleWorkbench } from '@/components/workbench/workbench-controller';
import { readProject } from '@/data/projects/read';
import { listedProjectThreadIds, readThreadIndex, readThreadRow } from '@/data/threads/read';
import { useActiveView } from '@/hooks/use-active-view';
import { getTerminalScope } from '@/hooks/use-terminal-scope';
import {
  isCommandPaletteKey,
  isFileSearchKey,
  isNavigatorToggleKey,
  isNewScratchThreadKey,
  isNewThreadKey,
  isPanelToggleKey,
  isProjectSettingsKey,
  isShortcutsDialogKey,
  isTerminalToggleKey,
  isWorkbenchToggleKey,
  isThreadHistoryKey,
  isThreadNavKey,
  isThreadSearchKey,
} from '@/lib/app-shortcut-keys';
import { createClientLogger } from '@/lib/client-logger';
import { focusedThreadId } from '@/lib/thread-focus';
import { TOOLS } from '@/lib/tool-panels/registry';
import { buildPath } from '@/lib/url';
import {
  type ActiveView,
  hasLeftPane,
  showsWorkbench,
  viewAcceptsTool,
} from '@/lib/views/registry';
import { useNavigatorStore } from '@/stores/navigator-store';
import { useProjectStore } from '@/stores/project-store';
import {
  SCRATCH_TERMINAL_SCOPE_ID,
  type TerminalTab,
  useTerminalStore,
} from '@/stores/terminal-store';
import { useThreadHistoryStore } from '@/stores/thread-history-store';
import { useUIStore } from '@/stores/ui-store';

const log = createClientLogger('hooks:global-shortcuts');

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const el = target;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

// ── Shortcut table ──────────────────────────────────────────────

interface ShortcutContext {
  navigate: NavigateFunction;
  toggleCommandPalette: () => void;
  toggleFileSearch: () => void;
  scheduleFocus: (callback: () => void) => void;
  getActiveView: () => ActiveView;
}

interface Shortcut {
  /** Debug name — not used at runtime beyond readability. */
  name: string;
  matches: (e: KeyboardEvent) => boolean;
  run: (e: KeyboardEvent, ctx: ShortcutContext) => void;
}

function consume(e: KeyboardEvent): void {
  e.preventDefault();
  e.stopPropagation();
}

/** Project of the focused thread, falling back to the selected project. */
function activeProjectId(): string | null {
  // A scratch thread's projectId is '' (no project): fall back like a missing one.
  return (
    readThreadRow(focusedThreadId())?.projectId || useProjectStore.getState().selectedProjectId
  );
}

function openCommandPalette(e: KeyboardEvent, ctx: ShortcutContext): void {
  consume(e);
  Reflect.set(window, '__paletteOpenTs', performance.now());
  log.info('shortcut.command_palette');
  ctx.toggleCommandPalette();
}

function openFileSearch(e: KeyboardEvent, ctx: ShortcutContext): void {
  consume(e);
  log.info('shortcut.file_search');
  ctx.toggleFileSearch();
}

function openShortcutsDialog(e: KeyboardEvent): void {
  if (isEditableTarget(e.target)) return;
  consume(e);
  log.info('shortcut.open_shortcuts');
  useUIStore.getState().toggleKeyboardShortcuts();
}

// Works from the prompt too, which takes the focus of every thread it opens.
// Not on macOS, where Option+arrow moves the caret by a word.
function walkThreadHistory(e: KeyboardEvent, ctx: ShortcutContext): void {
  if (isEditableTarget(e.target) && /mac/i.test(navigator.platform)) return;
  const history = useThreadHistoryStore.getState();
  const back = e.key === 'ArrowLeft';
  const entry = back ? history.goBack() : history.goForward();
  if (!entry) return;
  consume(e);
  log.info('shortcut.thread_history', { direction: back ? 'back' : 'forward' });
  showThreadInGrid(entry.threadId, ctx.navigate);
}

type SidebarThread = Thread;

/**
 * Match the sidebar's visible order + slice (see ProjectItem.tsx): pinned
 * first, then most-recent createdAt first, archived hidden, capped at the top
 * 5 visible rows so cycling stays within what the user actually sees.
 */
function visibleSidebarThreads(ids: string[]): SidebarThread[] {
  const { threadsById } = readThreadIndex();
  return ids
    .flatMap((id) => {
      const th = threadsById[id];
      return th && !th.archived ? [th] : [];
    })
    .sort((a, b) => {
      if (a.pinned && !b.pinned) return -1;
      if (!a.pinned && b.pinned) return 1;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    })
    .slice(0, 5);
}

function cycledThread(threads: SidebarThread[], delta: number): SidebarThread | undefined {
  // The focused id moves with the press itself, before the thread's payload
  // loads: read from the payload, rapid Alt+]/Alt+[ presses snapped to
  // `threads[1]` / `threads[length-1]` regardless of current position.
  const currentId = focusedThreadId();
  const currentIdx = currentId ? threads.findIndex((th) => th.id === currentId) : -1;
  const baseIdx = currentIdx >= 0 ? currentIdx : 0;
  const nextIdx = (baseIdx + delta + threads.length) % threads.length;
  return threads[nextIdx];
}

// Intentionally fires even when an editable element (e.g. the prompt input)
// has focus — after navigating to a new thread the prompt input auto-focuses,
// so requiring non-editable focus would make the second press a no-op.
function cycleProjectThreads(e: KeyboardEvent, ctx: ShortcutContext): void {
  const projectId = activeProjectId();
  if (!projectId) return;
  const ids = listedProjectThreadIds(projectId);
  if (ids.length < 2) return;
  const threads = visibleSidebarThreads(ids);
  if (threads.length < 2) return;
  const delta = e.key === ']' ? 1 : -1;
  const next = cycledThread(threads, delta);
  if (!next) return;
  consume(e);
  log.info('shortcut.thread_nav', { direction: delta > 0 ? 'next' : 'prev' });
  showThreadInGrid(next.id, ctx.navigate);
}

function openProjectSettings(e: KeyboardEvent, _ctx: ShortcutContext): void {
  consume(e);
  const projectId = activeProjectId();
  log.info('shortcut.project_settings', { projectId });
  useUIStore.getState().openProjectSettings(projectId, 'general');
}

function startNewThread(e: KeyboardEvent, ctx: ShortcutContext): void {
  const projectId = activeProjectId();
  if (!projectId) return;
  consume(e);
  log.info('shortcut.new_thread', { projectId });
  useUIStore.getState().startNewThread(projectId);
  ctx.navigate(buildPath(`/projects/${projectId}`));
}

function startNewScratchThread(e: KeyboardEvent, ctx: ShortcutContext): void {
  consume(e);
  log.info('shortcut.new_scratch_thread');
  useUIStore.getState().startNewScratchThread();
  ctx.navigate(buildPath('/scratch/new'));
}

type UIState = ReturnType<typeof useUIStore.getState>;

/** Alt+key toggles: one per tool with an `altKey` in the tool catalog, plus share. */
const PANEL_TOGGLES = new Map<string, (ui: UIState, view: ActiveView) => void>([
  ...TOOLS.flatMap((tool): Array<[string, (ui: UIState, view: ActiveView) => void]> =>
    tool.altKey
      ? [
          [
            tool.altKey,
            (_ui, view) => {
              if (!showsWorkbench(view) || !viewAcceptsTool(view.def, tool.id)) return;
              log.info(`shortcut.toggle_${tool.id}`);
              toggleTool(tool.id);
            },
          ],
        ]
      : [],
  ),
  [
    'h',
    (ui) => {
      // Share is owner-only: the dialog mounts (with its hidden marker) only on
      // a thread the user owns. Gate on the marker so we never strand a stale
      // `shareDialogOpen` flag on a thread with no share dialog.
      if (document.querySelector('[data-testid="share-thread-available"]')) {
        log.info('shortcut.toggle_share');
        ui.toggleShareDialog();
      }
    },
  ],
]);

function togglePanel(e: KeyboardEvent, ctx: ShortcutContext): void {
  const ui = useUIStore.getState();
  consume(e);
  PANEL_TOGGLES.get(e.key.toLowerCase())?.(ui, ctx.getActiveView());
}

function openThreadSearch(e: KeyboardEvent): void {
  consume(e);
  log.info('shortcut.thread_search');
  useUIStore.getState().toggleThreadSearch();
}

function firstTerminalCwd(scopeId: string, worktreePath: string | null | undefined): string {
  // Runner derives the actual cwd from `scratchThreadId`; this placeholder is
  // for display only.
  if (scopeId === SCRATCH_TERMINAL_SCOPE_ID) return '~';
  const project = readProject(scopeId);
  return worktreePath ?? project?.path ?? 'C:\\';
}

/**
 * Place the caret in the active terminal so the user can type immediately.
 * Hiding the panel unmounts the dockview terminal (xterm is destroyed +
 * removed from terminalRegistry), so on reopen the xterm is recreated
 * asynchronously (getXtermModules()). A single timed focus would race that
 * creation, so retry until the terminal is registered (capped), bailing if
 * the panel is hidden again or a modal dialog opens.
 */
function focusTerminalWhenReady(
  scopeId: string,
  activeId: string,
  scheduleFocus: ShortcutContext['scheduleFocus'],
): void {
  let tries = 0;
  const tryFocus = () => {
    if (!(useTerminalStore.getState().panelVisibleByProject[scopeId] ?? false)) return;
    if (document.querySelector('[role="dialog"][data-state="open"]')) return;
    const term = terminalRegistry.get(activeId);
    if (term) {
      term.focus();
      return;
    }
    if (tries++ < 30) scheduleFocus(tryFocus);
  };
  scheduleFocus(tryFocus);
}

function toggleTerminal(e: KeyboardEvent, ctx: ShortcutContext): void {
  e.preventDefault();
  log.info('shortcut.terminal_toggle');
  const store = useTerminalStore.getState();
  const { scopeId, scratchThreadId, sandboxThreadId, worktreePath } = getTerminalScope();
  if (!scopeId) return;
  const scopeTabs = store.tabs.filter((t) => t.projectId === scopeId);
  const isVisible = store.panelVisibleByProject[scopeId] ?? false;
  if (scopeTabs.length === 0 && !isVisible) {
    store.addTab({
      id: crypto.randomUUID(),
      label: 'Terminal 1',
      cwd: firstTerminalCwd(scopeId, worktreePath),
      alive: true,
      projectId: scopeId,
      type: 'pty',
      scratchThreadId: scratchThreadId ?? undefined,
      sandboxThreadId,
    });
    return;
  }
  store.togglePanel(scopeId);
  // Only focus when opening (not hiding) the panel.
  if (isVisible) return;
  const activeId = activeScopeTabId(store.activeTabId, scopeTabs);
  if (activeId) focusTerminalWhenReady(scopeId, activeId, ctx.scheduleFocus);
}

function activeScopeTabId(
  activeTabId: string | null,
  scopeTabs: TerminalTab[],
): string | undefined {
  if (activeTabId && scopeTabs.some((t) => t.id === activeTabId)) return activeTabId;
  return scopeTabs[scopeTabs.length - 1]?.id;
}

/**
 * Ordered shortcut table — the FIRST matching entry handles the event (even
 * when its action decides to bail without preventDefault), mirroring the
 * original if/return chain. Keep this order: e.g. Ctrl+Shift+P must resolve to
 * the command palette before Ctrl+P's file search is considered.
 */
const SHORTCUTS: readonly Shortcut[] = [
  {
    // Ctrl+K or Ctrl+Shift+P for command palette (toggle)
    name: 'command-palette',
    matches: isCommandPaletteKey,
    run: openCommandPalette,
  },
  {
    // Ctrl+P for file search (toggle)
    name: 'file-search',
    matches: isFileSearchKey,
    run: openFileSearch,
  },
  {
    // "?" to open keyboard shortcuts dialog (ignored when typing in inputs)
    name: 'shortcuts-dialog',
    matches: isShortcutsDialogKey,
    run: openShortcutsDialog,
  },
  {
    // Alt+ArrowLeft / Alt+ArrowRight to walk through visited threads (browser-style)
    name: 'thread-history',
    matches: isThreadHistoryKey,
    run: walkThreadHistory,
  },
  {
    // Alt+] / Alt+[ to navigate threads in active project (next / previous)
    name: 'thread-nav',
    matches: isThreadNavKey,
    run: cycleProjectThreads,
  },
  {
    // Ctrl+, to open project settings (general page)
    name: 'project-settings',
    matches: isProjectSettingsKey,
    run: openProjectSettings,
  },
  {
    // Alt+N to start a new thread for the active project
    name: 'new-thread',
    matches: isNewThreadKey,
    run: startNewThread,
  },
  {
    // Alt+S to start a new scratch thread (projectless)
    name: 'new-scratch-thread',
    matches: isNewScratchThreadKey,
    run: startNewScratchThread,
  },
  {
    // Alt+G / Alt+F / Alt+H / Alt+M toggle the right-sidebar panels:
    //   Alt+G → commit (review/diff)    Alt+F → file manager (project files)
    //   Alt+H → share dialog            Alt+M → comments
    // preventDefault() also suppresses the macOS Option+letter typographic
    // glyphs and Chrome's Alt+F app-menu when the key is handled here.
    name: 'toggle-panel',
    matches: isPanelToggleKey,
    run: togglePanel,
  },
  {
    // Ctrl+Shift+L opens the thread search popup (the `/list` search in a
    // dialog), scoped to the current thread's project by default. (Was
    // Ctrl+Shift+F until text-in-files search took that slot, as in VSCode.)
    name: 'thread-search',
    matches: isThreadSearchKey,
    run: openThreadSearch,
  },
  {
    // Ctrl+` to toggle terminal
    name: 'terminal-toggle',
    matches: isTerminalToggleKey,
    run: toggleTerminal,
  },
  {
    // Ctrl+B shows or hides the left pane, in the views that have one.
    name: 'navigator-toggle',
    matches: isNavigatorToggleKey,
    run: (e, ctx) => {
      consume(e);
      if (!hasLeftPane(ctx.getActiveView())) return;
      log.info('shortcut.toggle_navigator');
      useNavigatorStore.getState().toggle();
    },
  },
  {
    // Ctrl+Alt+B shows or hides the right workbench (openspec `unified-tool-workbench`), in the
    // views that show one.
    name: 'workbench-toggle',
    matches: isWorkbenchToggleKey,
    run: (e, ctx) => {
      consume(e);
      if (!showsWorkbench(ctx.getActiveView())) return;
      log.info('shortcut.toggle_workbench');
      toggleWorkbench();
    },
  },
];

export function useGlobalShortcuts(
  toggleCommandPalette: () => void,
  toggleFileSearch: () => void,
  toggleTextSearch: () => void,
) {
  const navigate = useNavigate();
  const activeView = useActiveView();
  const activeViewRef = useRef(activeView);
  useEffect(() => {
    activeViewRef.current = activeView;
  }, [activeView]);

  useEffect(() => {
    const focusTimeouts = new Set<ReturnType<typeof setTimeout>>();
    const scheduleFocus = (callback: () => void) => {
      const timeout = setTimeout(() => {
        focusTimeouts.delete(timeout);
        callback();
      }, 60);
      focusTimeouts.add(timeout);
    };
    const ctx: ShortcutContext = {
      navigate,
      toggleCommandPalette,
      toggleFileSearch,
      scheduleFocus,
      getActiveView: () => activeViewRef.current,
    };

    const handler = (e: KeyboardEvent) => {
      SHORTCUTS.find((shortcut) => shortcut.matches(e))?.run(e, ctx);
    };
    window.addEventListener('keydown', handler);
    return () => {
      window.removeEventListener('keydown', handler);
      for (const timeout of focusTimeouts) clearTimeout(timeout);
      focusTimeouts.clear();
    };
  }, [navigate, toggleCommandPalette, toggleFileSearch, toggleTextSearch]);

  // Ctrl+Shift+F for text search (matches VSCode). Registered in CAPTURE
  // phase with `stopImmediatePropagation` so no component listener can
  // swallow it. Uses `e.code === 'KeyF'` (physical key, IME/layout-
  // independent) rather than `e.key`.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey) return;
      if (e.code !== 'KeyF') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      log.info('shortcut.text_search');
      toggleTextSearch();
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [toggleTextSearch]);
}
