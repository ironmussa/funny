import { describe, expect, test, mock } from 'bun:test';

import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';

import { useMobileNavigation } from '@/hooks/use-mobile-navigation';
import { focusedThreadId, isGridShown } from '@/lib/thread-focus';
import { getNavigate } from '@/stores/thread-store-internals';

mock.module('@/hooks/use-org-auto-switch', () => ({ useOrgAutoSwitch: () => {} }));

function setup(route = '/') {
  return renderHook(
    () => ({
      ...useMobileNavigation(true),
      location: useLocation(),
      navigate: useNavigate(),
    }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>
      ),
    },
  );
}

describe('mobile URL navigation', () => {
  test.each([
    ['/acme/projects/p1/threads/t1', 'chat'],
    ['/projects/p1', 'threads'],
    ['/projects/p1?view=search&q=hello&case=1', 'search'],
    ['/projects/p1?view=newThread', 'newThread'],
    ['/projects/p1?view=settings', 'settings'],
    ['/projects/p1/settings/general', 'settings'],
    ['/scratch/t1', 'chat'],
    ['/threads?thread=t1', 'chat'],
    ['/acme/threads?thread=t1', 'chat'],
    ['/threads', 'projects'],
    ['/', 'projects'],
    ['/?view=preferences', 'preferences'],
    ['/acme/preferences/sandboxes', 'preferences'],
  ])('restores %s on a fresh mount', (route, screen) => {
    const { result } = setup(route);
    expect<unknown>(result.current.view.screen).toBe(screen);
    expect(result.current.location.pathname + result.current.location.search).toBe(route);
  });

  test('a grid link (a notification) opens its thread', () => {
    const { result } = setup('/threads?thread=t1');
    expect(result.current.view).toMatchObject({ screen: 'chat', threadId: 't1' });
    expect(focusedThreadId()).toBe('t1');
    expect(isGridShown()).toBe(false);
  });

  test('updates the URL, preserves the org, and follows back and forward', async () => {
    const { result } = setup('/acme/');
    act(() => result.current.setView({ screen: 'threads', projectId: 'p1' }));
    expect(result.current.location.pathname).toBe('/acme/projects/p1');
    act(() =>
      result.current.setView({ screen: 'chat', projectId: 'p1', threadId: 't1', from: 'threads' }),
    );
    expect(result.current.location.pathname).toBe('/acme/projects/p1/threads/t1');
    expect(focusedThreadId()).toBe('t1');
    await act(() => result.current.navigate(-1));
    expect(result.current.view.screen).toBe('threads');
    expect(focusedThreadId()).toBeNull();
    await act(() => result.current.navigate(1));
    expect(result.current.view.screen).toBe('chat');
  });

  test('preserves search and case through a result, reload and return', () => {
    const { result, unmount } = setup('/projects/p1?view=search');
    act(() => result.current.setSearchQuery('hello world'));
    act(() => result.current.setSearchCaseSensitive(true));
    act(() =>
      result.current.setView({ screen: 'chat', projectId: 'p1', threadId: 't1', from: 'search' }),
    );
    const route = result.current.location.pathname + result.current.location.search;
    unmount();
    const restored = setup(route);
    expect(restored.result.current.view).toMatchObject({ screen: 'chat', from: 'search' });
    act(() => restored.result.current.setView({ screen: 'search', projectId: 'p1' }));
    expect(restored.result.current.searchQuery).toBe('hello world');
    expect(restored.result.current.searchCaseSensitive).toBe(true);
  });

  test('store navigation updates both URL and screen', () => {
    const { result } = setup();
    act(() => getNavigate()?.('/projects/p1/threads/t2'));
    expect(result.current.location.pathname).toBe('/projects/p1/threads/t2');
    expect(result.current.view).toMatchObject({ screen: 'chat', threadId: 't2' });
  });

  test('created thread replaces the composer history entry', async () => {
    const { result } = setup('/projects/p1');
    act(() => result.current.setView({ screen: 'newThread', projectId: 'p1' }));
    act(() =>
      result.current.setView(
        { screen: 'chat', projectId: 'p1', threadId: 't1', from: 'threads' },
        true,
      ),
    );
    await act(() => result.current.navigate(-1));
    expect(result.current.view.screen).toBe('threads');
  });
  test('opens add project and preserves organization through browser history', async () => {
    const { result } = setup('/acme/');
    act(() => result.current.setView({ screen: 'addProject' }));
    expect(result.current.location.pathname).toBe('/acme/new');
    expect(result.current.view.screen).toBe('addProject');
    await act(() => result.current.navigate(-1));
    expect(result.current.view.screen).toBe('projects');
  });

  test('opens preferences and returns to the projects', async () => {
    const { result } = setup('/acme/');
    act(() => result.current.setView({ screen: 'preferences' }));
    expect(result.current.location.pathname + result.current.location.search).toBe(
      '/acme/?view=preferences',
    );
    expect(result.current.view.screen).toBe('preferences');
    await act(() => result.current.navigate(-1));
    expect(result.current.view.screen).toBe('projects');
  });

  test('restores the add-project screen on reload', () => {
    expect(setup('/new').result.current.view.screen).toBe('addProject');
  });
});
