import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { act, cleanup, render } from '@testing-library/react';
import { useEffect } from 'react';
import { BrowserRouter } from 'react-router-dom';

import { useGridUrlSelection } from '@/components/live-columns/use-grid-url-selection';
import { useRevealPickedProject } from '@/components/live-columns/use-reveal-picked-project';
import { seedProjects } from '@/data/projects/testing';
import { useSidebarProjectUrlSync } from '@/hooks/use-sidebar-project-url';
import { useProjectStore } from '@/stores/project-store';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useUIStore } from '@/stores/ui-store';

let reveal: (projectId: string) => void = () => {};

/** The parts of the app and its grid that write the URL. */
function Grid() {
  useSidebarProjectUrlSync();
  useGridUrlSelection(useUIStore((s) => s.gridSelectedThreadId));
  const revealPicked = useRevealPickedProject();
  useEffect(() => {
    reveal = revealPicked;
  }, [revealPicked]);
  return null;
}

const project = (id: string) => ({ id, name: id, path: `/${id}`, createdAt: '', userId: 'u' });

describe('a new thread on a project outside the filter', () => {
  beforeEach(() => {
    seedProjects([project('a'), project('b')] as never);
    useProjectStore.setState({ initialized: true });
    useSidebarProjectStore.getState().setProjectIds(['a']);
    useUIStore.setState({ gridSelectedThreadId: 't1' });
    window.history.replaceState(null, '', '/threads?projects=a&thread=t1');
  });
  afterEach(() => {
    cleanup();
    useSidebarProjectStore.getState().setProjectIds([]);
    useProjectStore.setState({ initialized: false });
    useUIStore.setState({ gridSelectedThreadId: null });
    window.history.replaceState(null, '', '/');
  });

  test('its project stays in the filter when the compose cell takes the focus', async () => {
    render(
      <BrowserRouter>
        <Grid />
      </BrowserRouter>,
    );
    await act(async () => {
      // The router shows a navigation later than the selection changes: the
      // compose cell clears the selection while the URL still reads as before.
      reveal('b');
      useUIStore.getState().setGridSelectedThreadId(null);
    });
    expect(useSidebarProjectStore.getState().projectIds).toEqual(['a', 'b']);
    const params = new URLSearchParams(window.location.search);
    expect(params.get('projects')).toBe('a,b');
    expect(params.get('thread')).toBeNull();
  });
});
