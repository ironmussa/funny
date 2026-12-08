import {
  createAuthSessionStore,
  createStore,
  createThreadNavigationStore,
  createThreadWorkspaceStore,
} from '@funny/client-core';

import { NativeDockLayoutPreference } from './dock-layout-preference';
import { NativeFileTreeService } from './file-tree-state';
import { createNativeGitStatusStore } from './git-status-state';
import type { NativeClientComposition } from './platform/composition';
import { NativeAuthService } from './services/auth';
import { NativeRealtimeService } from './services/realtime';
import type { NativeSocket } from './services/realtime';
import { createNativeRealtimeActions } from './services/realtime-actions';
import { createNativeThreadCommands } from './services/thread-commands';
import { NativeThreadDataService } from './services/thread-data';
import { NativeThemePreferenceService } from './theme-preference';
import { NativeThreadGridService } from './thread-grid-state';

export function createNativeApplicationServices(
  composition: NativeClientComposition,
  options: {
    socketFactory?: (input: {
      origin: string;
      cookie: string;
      clientOrigin: string;
    }) => NativeSocket;
  } = {},
) {
  const statusState = createStore<{
    phase: 'bootstrapping' | 'ready' | 'error';
    error: string | null;
  }>(() => ({ phase: 'bootstrapping', error: null }));
  const authState = createAuthSessionStore();
  const navigationState = createThreadNavigationStore();
  const workspaceState = createThreadWorkspaceStore();
  const gitStatusState = createNativeGitStatusStore();
  const dockLayoutPreference = new NativeDockLayoutPreference(composition.platform.storage);
  const fileTree = new NativeFileTreeService({
    platform: composition.platform,
    clientOrigin: composition.clientOrigin,
  });
  const themePreference = new NativeThemePreferenceService(composition.platform.storage);
  const grid = new NativeThreadGridService(composition.platform.storage);
  const auth = new NativeAuthService({
    platform: composition.platform,
    cookies: composition.cookies,
    state: authState,
    clientOrigin: composition.clientOrigin,
  });
  const data = new NativeThreadDataService({
    composition,
    auth,
    authState,
    navigation: navigationState,
    workspace: workspaceState,
    gitStatus: gitStatusState,
  });
  const commands = createNativeThreadCommands({ composition, workspace: workspaceState });
  const realtime = new NativeRealtimeService({
    platform: composition.platform,
    cookies: composition.cookies,
    actions: createNativeRealtimeActions({
      workspace: workspaceState,
      navigation: navigationState,
      gitStatus: gitStatusState,
      diagnostics: composition.platform.diagnostics,
    }),
    effects: {
      emit(effect) {
        if (effect.type !== 'agent-result') return;
        composition.platform.effects.emit({
          type: 'toast',
          level: effect.status === 'completed' ? 'success' : 'error',
          message: effect.status === 'completed' ? 'Agent completed' : 'Agent failed',
          description: effect.errorReason,
        });
      },
    },
    clientOrigin: composition.clientOrigin,
    socketFactory: options.socketFactory,
    refreshForFocus: () => {
      void data.resyncSelected();
      void data.resyncThreads(grid.current().columns);
    },
    refreshForReconnect: () => {
      void data.resyncSelected();
      void data.resyncThreads(grid.current().columns);
    },
    onSessionRejected() {
      auth.rejectSession();
      navigationState.getState().removeProtectedResources();
      workspaceState.getState().clearProtectedResources();
      gitStatusState.getState().clear();
      fileTree.clear();
      grid.clear();
    },
  });

  return {
    statusState,
    authState,
    navigationState,
    workspaceState,
    gitStatusState,
    dockLayoutPreference,
    fileTree,
    themePreference,
    grid,
    auth,
    realtime,
    data,
    commands,
    /**
     * Opens a thread picked in the sidebar: in the thread view it replaces the
     * shown thread; in the grid it gets a column (or keeps its own) and is selected.
     */
    openThread(threadId: string): Promise<boolean> {
      if (grid.current().view !== 'grid') return data.selectThread(threadId);
      grid.addColumn(threadId);
      return data.focusThread(threadId);
    },
    /** Shows the grid; an empty grid starts with the thread that was open. */
    showGrid(): void {
      const selected = workspaceState.getState().selectedThreadId;
      if (selected && grid.current().columns.length === 0) grid.addColumn(selected);
      grid.setView('grid');
    },
    /** Shows the selected thread alone. */
    showThread(): void {
      grid.setView('thread');
    },
    async start() {
      statusState.setState({ phase: 'bootstrapping', error: null });
      try {
        const session = await auth.restore();
        if (session) {
          await data.loadNavigation();
          realtime.connect();
        }
        statusState.setState({ phase: 'ready', error: null });
        return session;
      } catch (error) {
        statusState.setState({
          phase: 'error',
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
    },
    async signIn(username: string, password: string) {
      statusState.setState({ phase: 'bootstrapping', error: null });
      try {
        const session = await auth.signIn(username, password);
        await data.loadNavigation();
        realtime.connect();
        statusState.setState({ phase: 'ready', error: null });
        return session;
      } catch (error) {
        statusState.setState({
          phase: 'error',
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    },
    async retry() {
      statusState.setState({ phase: 'bootstrapping', error: null });
      try {
        if (authState.getState().phase === 'authenticated') {
          await data.loadNavigation();
          realtime.connect();
          statusState.setState({ phase: 'ready', error: null });
          return true;
        }
        const session = await auth.restore();
        if (session) {
          await data.loadNavigation();
          realtime.connect();
        }
        statusState.setState({ phase: 'ready', error: null });
        return session !== null;
      } catch (error) {
        statusState.setState({
          phase: 'error',
          error: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
    },
    async logout() {
      realtime.disconnect();
      try {
        await auth.logout();
      } finally {
        navigationState.getState().removeProtectedResources();
        workspaceState.getState().clearProtectedResources();
        gitStatusState.getState().clear();
        fileTree.clear();
        grid.clear();
        statusState.setState({ phase: 'ready', error: null });
      }
    },
    dispose() {
      realtime.disconnect();
      fileTree.clear();
      themePreference.dispose();
      grid.dispose();
      composition.transport.dispose();
    },
  };
}

export type NativeApplicationServices = ReturnType<typeof createNativeApplicationServices>;
