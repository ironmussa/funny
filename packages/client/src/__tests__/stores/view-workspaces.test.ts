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

  test('reads the saved views on the next load', async () => {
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
    expect(savedWorkspace('factory')).toEqual({
      location: '/projects/p/threads/t?left=factory',
      docks: ['review', 'terminal'],
      reviewSubTab: 'ci',
    });
  });

  test('writes what it saves to localStorage', () => {
    useViewWorkspacesStore.getState().save('threads', { location: '/', docks: ['files'] });
    expect(localStorage.getItem(VIEW_WORKSPACES_KEY)).toContain('"files"');
  });

  test('drops docks this build no longer has and locations outside the app', async () => {
    localStorage.setItem(
      VIEW_WORKSPACES_KEY,
      JSON.stringify({
        state: {
          workspaces: {
            threads: { location: '/', docks: ['review', 'nope'] },
            kanban: { location: 'http://elsewhere', docks: [] },
          },
        },
        version: 0,
      }),
    );
    await useViewWorkspacesStore.persist.rehydrate();
    expect(savedWorkspace('threads')).toEqual({ location: '/', docks: ['review'] });
    expect(savedWorkspace('kanban')).toBeUndefined();
  });

  test('saving the same workspace does not write', () => {
    useViewWorkspacesStore.getState().save('threads', { location: '/', docks: ['files'] });
    const before = useViewWorkspacesStore.getState().workspaces;
    useViewWorkspacesStore.getState().save('threads', { location: '/', docks: ['files'] });
    expect(useViewWorkspacesStore.getState().workspaces).toBe(before);
  });
});
