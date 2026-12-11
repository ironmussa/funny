import { afterEach, describe, expect, mock, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { makeRendererBenchmarkFixtures } from '@funny/client-benchmark';
import { createTestRoot, hasNativeTestRenderer } from '@gpuix/react/testing';

import { GpuixClientApp, THREAD_RETAINED_WINDOW_SIZE } from '../app';
import { createNativeApplicationServices } from '../application';
import { createNativeClientComposition } from '../platform/composition';
import type { NativeHeaders } from '../platform/transport';
import { buildMessage, buildProject, buildThread, buildToolCall } from './helpers/fixtures';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

class HeadersStub implements NativeHeaders {
  get(): string | null {
    return null;
  }
  forEach(): void {}
}

describe('native read-only shell', () => {
  // The native renderer opens a real window on Windows and macOS; pre-push sets
  // FUNNY_SKIP_NATIVE_WINDOW_TESTS so a push does not pop windows (CI runs them).
  const nativeTest =
    hasNativeTestRenderer && !process.env.FUNNY_SKIP_NATIVE_WINDOW_TESTS ? test : test.skip;

  nativeTest('exposes actionable controls only in diagnostic mode', () => {
    const directory = mkdtempSync(join(tmpdir(), 'funny-native-diagnostics-'));
    directories.push(directory);
    const composition = createNativeClientComposition({
      dataDirectory: directory,
      persistentSession: false,
      diagnosticSink: () => undefined,
      fetch: async () => ({
        status: 200,
        ok: true,
        headers: new HeadersStub(),
        text: async () => '{}',
      }),
    });
    const application = createNativeApplicationServices(composition);
    application.authState.getState().authenticate({
      id: 'u1',
      username: 'ada',
      displayName: 'Ada',
      role: 'user',
    });
    application.navigationState
      .getState()
      .replaceProjects([buildProject({ id: 'p1', name: 'Project' })]);
    application.navigationState
      .getState()
      .replaceProjectThreads('p1', [
        buildThread({ id: 't1', projectId: 'p1', title: 'Diagnostics' }),
      ]);
    application.workspaceState.getState().selectThread('t1');
    application.workspaceState.getState().replaceInitialPage('t1', {
      messages: [
        buildMessage({
          id: 'm1',
          threadId: 't1',
          role: 'assistant',
          content: 'Ready',
        }),
      ],
      hasMore: false,
    });
    application.statusState.setState({ phase: 'ready', error: null });
    const resetFrameStats = mock(() => undefined);
    const root = createTestRoot({ width: 1440, height: 900 });
    root.render(
      <GpuixClientApp application={application} diagnostics onResetFrameStats={resetFrameStats} />,
    );

    const toggle = root.renderer.findByTestId('rich-content-toggle');
    const reset = root.renderer.findByTestId('frame-stats-reset');
    expect(toggle).toBeDefined();
    expect(reset).toBeDefined();
    expect(root.renderer.findByText('Rendering: Rich')).toBeDefined();
    const toggleBounds = root.renderer.getElementBounds(toggle!.id)!;
    root.renderer.nativeSimulateClick(
      toggleBounds.x + toggleBounds.width / 2,
      toggleBounds.y + toggleBounds.height / 2,
    );
    expect(root.renderer.findByText('Rendering: Fast')).toBeDefined();
    const resetBounds = root.renderer.getElementBounds(reset!.id)!;
    root.renderer.nativeSimulateClick(
      resetBounds.x + resetBounds.width / 2,
      resetBounds.y + resetBounds.height / 2,
    );
    expect(resetFrameStats).toHaveBeenCalledTimes(1);

    root.render(<GpuixClientApp application={application} />);
    expect(root.renderer.findByTestId('rich-content-toggle')).toBeUndefined();
    expect(root.renderer.findByTestId('frame-stats-reset')).toBeUndefined();
    application.dispose();
    root.unmount();
  });

  nativeTest('keeps window lifecycle active while focus moves between child controls', () => {
    const directory = mkdtempSync(join(tmpdir(), 'funny-native-focus-'));
    directories.push(directory);
    const composition = createNativeClientComposition({
      dataDirectory: directory,
      persistentSession: false,
      diagnosticSink: () => undefined,
      fetch: async () => ({
        status: 200,
        ok: true,
        headers: new HeadersStub(),
        text: async () => '{}',
      }),
    });
    const application = createNativeApplicationServices(composition);
    application.statusState.setState({ phase: 'ready', error: null });
    application.authState.getState().becomeAnonymous();
    const snapshots: Array<{ focused: boolean; visible: boolean }> = [];
    const unsubscribe = composition.lifecycle.subscribe((snapshot) => snapshots.push(snapshot));
    const root = createTestRoot();
    root.render(<GpuixClientApp application={application} />);

    const inputs = root.renderer.findByType('input');
    expect(inputs).toHaveLength(2);
    root.renderer.focusElement(inputs[0]!.id);
    root.renderer.flush();
    root.renderer.focusElement(inputs[1]!.id);
    root.renderer.flush();

    expect(composition.lifecycle.current()).toEqual({
      focused: true,
      visible: true,
    });
    expect(snapshots).toEqual([]);
    unsubscribe();
    application.dispose();
    root.unmount();
  });

  nativeTest('virtualizes both navigation and the canonical 500-message inventory', () => {
    const directory = mkdtempSync(join(tmpdir(), 'funny-native-shell-'));
    directories.push(directory);
    const composition = createNativeClientComposition({
      dataDirectory: directory,
      persistentSession: false,
      diagnosticSink: () => undefined,
      fetch: async () => ({
        status: 200,
        ok: true,
        headers: new HeadersStub(),
        text: async () => '{}',
      }),
    });
    const application = createNativeApplicationServices(composition);
    const fixture = makeRendererBenchmarkFixtures().a;
    application.authState.getState().authenticate({
      id: 'u1',
      username: 'ada',
      displayName: 'Ada',
      role: 'user',
    });
    application.navigationState
      .getState()
      .replaceProjects([buildProject({ id: 'p1', name: 'Project' })]);
    application.navigationState.getState().replaceProjectThreads('p1', [
      buildThread({
        id: fixture.threadId,
        projectId: 'p1',
        title: 'Long thread',
        status: 'idle',
      }),
    ]);
    // Without a ready status the app stays on "Restoring session…".
    application.statusState.setState({ phase: 'ready', error: null });
    application.workspaceState.getState().selectThread(fixture.threadId);
    application.gitStatusState.getState().replace([
      {
        threadId: fixture.threadId,
        branchKey: 'project:p1:branch:main',
        state: 'dirty',
        dirtyFileCount: 3,
        unpushedCommitCount: 0,
        unpulledCommitCount: 0,
        hasRemoteBranch: true,
        isMergedIntoBase: false,
        linesAdded: 24,
        linesDeleted: 7,
      },
    ]);
    application.workspaceState.getState().replaceInitialPage(fixture.threadId, {
      messages: fixture.messages,
      hasMore: false,
      total: fixture.counts.messages,
      windowStart: 0,
    });
    application.workspaceState.getState().upsertToolCall(
      fixture.threadId,
      buildToolCall({
        id: 'large-output',
        messageId: fixture.messages[fixture.messages.length - 1].id,
        name: 'Large result',
        input: '{}',
        output: `${'x'.repeat(1_000_000)}tail-marker`,
      }),
    );
    const root = createTestRoot({ width: 1440, height: 900 });
    root.render(<GpuixClientApp application={application} />);
    const virtualLists = root.renderer.findByType('virtual-list');
    expect(virtualLists).toHaveLength(2);
    expect(virtualLists[0]!.children.length).toBeGreaterThan(2);
    expect(virtualLists[1]!.children).toHaveLength(THREAD_RETAINED_WINDOW_SIZE);
    // GPUIX reports bounds for layout elements, not for the <virtual-list>
    // itself; measure the scrollable container it fills instead.
    const sidebarContainer = virtualLists[0]!.parentId;
    expect(sidebarContainer).not.toBeNull();
    const sidebarBounds = root.renderer.getElementBounds(sidebarContainer!);
    expect(sidebarBounds?.width).toBeGreaterThan(0);
    expect(sidebarBounds?.height).toBeGreaterThan(0);
    // Rich presentation is the default, so retained rows may render markdown;
    // what matters is that the 500-message history is not laid out at once.
    expect(root.renderer.findByType('markdown').length).toBeLessThanOrEqual(
      THREAD_RETAINED_WINDOW_SIZE,
    );
    expect(root.renderer.findByType('code').length).toBeLessThanOrEqual(
      THREAD_RETAINED_WINDOW_SIZE,
    );
    expect(root.renderer.getPaintedText()).toContain('Long thread');
    expect(root.renderer.findByTestId('navigation-diff-summary')).toBeDefined();
    // Layout controls live in the rails, as on the web, not in the thread header.
    expect(root.renderer.findByTestId('view-rail')).toBeDefined();
    expect(root.renderer.findByTestId('view-switch-grid')).toBeDefined();
    expect(root.renderer.findByTestId('tool-rail')).toBeDefined();
    expect(root.renderer.findByTestId('grid-view-toggle')).toBeFalsy();
    // The files dock shows by default only on wide windows, and the host may cap
    // the requested width; open it through the toolbar toggle when it is hidden.
    if (!root.renderer.findByTestId('files-diff-summary')) {
      const filesToggle = root.renderer.findByTestId('file-tree-toggle');
      expect(filesToggle).toBeDefined();
      const toggleBounds = root.renderer.getElementBounds(filesToggle!.id)!;
      root.renderer.nativeSimulateClick(
        toggleBounds.x + toggleBounds.width / 2,
        toggleBounds.y + toggleBounds.height / 2,
      );
    }
    expect(root.renderer.findByTestId('files-diff-summary')).toBeDefined();
    expect(root.renderer.getPaintedText()).toContain('+24');
    // A tool call starts closed, as on the web: its row shows, its million-character output does not.
    const painted = root.renderer.getPaintedText();
    expect(root.renderer.findByTestId('tool-call-toggle-large-output')).toBeDefined();
    expect(painted.some((text) => text.includes('tail-marker'))).toBeFalse();
    const toggle = root.renderer.findByTestId('tool-call-toggle-large-output')!;
    const toggleRow = root.renderer.getElementBounds(toggle.id)!;
    root.renderer.nativeSimulateClick(
      toggleRow.x + toggleRow.width / 2,
      toggleRow.y + toggleRow.height / 2,
    );
    // Opened, it shows the first page and says how much it hides (painted runs are whole strings).
    const opened = root.renderer.getPaintedText();
    expect(opened.some((text) => text.includes('characters hidden'))).toBeTrue();
    expect(opened.some((text) => text.includes('tail-marker'))).toBeFalse();
    application.dispose();
    root.unmount();
  });

  nativeTest('shows the grid threads in columns and takes one out with its close button', () => {
    const directory = mkdtempSync(join(tmpdir(), 'funny-native-grid-'));
    directories.push(directory);
    const composition = createNativeClientComposition({
      dataDirectory: directory,
      persistentSession: false,
      diagnosticSink: () => undefined,
      fetch: async () => ({
        status: 200,
        ok: true,
        headers: new HeadersStub(),
        text: async () => '{}',
      }),
    });
    const application = createNativeApplicationServices(composition);
    application.authState.getState().authenticate({
      id: 'u1',
      username: 'ada',
      displayName: 'Ada',
      role: 'user',
    });
    application.navigationState
      .getState()
      .replaceProjects([buildProject({ id: 'p1', name: 'Project' })]);
    application.navigationState
      .getState()
      .replaceProjectThreads('p1', [
        buildThread({ id: 't1', projectId: 'p1', title: 'First column' }),
        buildThread({ id: 't2', projectId: 'p1', title: 'Second column' }),
      ]);
    application.workspaceState.getState().selectThread('t1');
    // An empty grid starts with the open thread; t2 then gets its own column.
    application.showGrid();
    application.grid.addColumn('t2');
    application.statusState.setState({ phase: 'ready', error: null });
    const root = createTestRoot({ width: 1600, height: 900 });
    root.render(<GpuixClientApp application={application} />);

    expect(root.renderer.findByTestId('grid-view')).toBeDefined();
    expect(root.renderer.findByTestId('grid-column-t1')).toBeDefined();
    expect(root.renderer.findByTestId('grid-column-t2')).toBeDefined();
    // The first column's button: the host may cap the window below the requested
    // width (the macOS and Windows CI runners do), and a click past the cap hits nothing.
    const remove = root.renderer.findByTestId('grid-remove-t1')!;
    const bounds = root.renderer.getElementBounds(remove.id)!;
    root.renderer.nativeSimulateClick(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    expect(application.grid.current().columns).toEqual(['t2']);
    application.dispose();
    root.unmount();
  });
});
