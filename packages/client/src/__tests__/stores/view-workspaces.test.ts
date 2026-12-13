import { beforeEach, describe, expect, test } from 'bun:test';

import {
  VIEW_WORKSPACES_KEY,
  savedWorkspace,
  useViewWorkspacesStore,
} from '@/stores/view-workspaces';

describe('view workspaces store', () => {
  beforeEach(() => {
    localStorage.clear();
    useViewWorkspacesStore.setState({ workspaces: {} });
  });

  test('reads the saved views on the next load, mapping old docks onto tools', async () => {
    localStorage.setItem(
      VIEW_WORKSPACES_KEY,
      JSON.stringify({
        state: {
          workspaces: {
            factory: {
              location: '/projects/p/threads/t?left=factory',
              docks: ['review', 'terminal'],
              reviewSubTab: 'ci',
            },
          },
        },
        version: 0,
      }),
    );
    await useViewWorkspacesStore.persist.rehydrate();
    // A workspace from before the workbench: its docks map onto tools.
    expect(savedWorkspace('factory')).toEqual({
      location: '/projects/p/threads/t?left=factory',
      tools: ['changes', 'terminal'],
    });
  });

  test('writes what it saves to localStorage', () => {
    useViewWorkspacesStore.getState().save('threads', { location: '/', tools: ['files'] });
    expect(localStorage.getItem(VIEW_WORKSPACES_KEY)).toContain('"files"');
  });

  test('drops tools this build no longer has and locations outside the app', async () => {
    localStorage.setItem(
      VIEW_WORKSPACES_KEY,
      JSON.stringify({
        state: {
          workspaces: {
            threads: { location: '/', tools: ['history', 'nope'] },
            grid: { location: '/threads', docks: ['github'], reviewSubTab: 'issues' },
            kanban: { location: 'http://elsewhere', tools: [] },
          },
        },
        version: 0,
      }),
    );
    await useViewWorkspacesStore.persist.rehydrate();
    expect(savedWorkspace('threads')).toEqual({ location: '/', tools: ['history'] });
    expect(savedWorkspace('grid')).toEqual({ location: '/threads', tools: ['issues'] });
    expect(savedWorkspace('kanban')).toBeUndefined();
  });

  test('saving the same workspace does not write', () => {
    useViewWorkspacesStore.getState().save('threads', { location: '/', tools: ['files'] });
    const before = useViewWorkspacesStore.getState().workspaces;
    useViewWorkspacesStore.getState().save('threads', { location: '/', tools: ['files'] });
    expect(useViewWorkspacesStore.getState().workspaces).toBe(before);
  });
});
