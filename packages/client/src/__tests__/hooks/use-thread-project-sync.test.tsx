import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from 'bun:test';

import { renderHook } from '@testing-library/react';
import { errAsync } from 'neverthrow';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';

import { parseRoute } from '@/hooks/route-parser';
import { useThreadProjectSync } from '@/hooks/use-thread-project-sync';
import { api } from '@/lib/api';
import { gitApi } from '@/lib/api/git';
import { projectsApi } from '@/lib/api/projects';
import { threadsApi } from '@/lib/api/threads';
import { useProjectStore } from '@/stores/project-store';

import { flushAsyncUpdates } from '../helpers/render';

// Selecting a project loads its threads, branches and git status; none of that
// is under test here, so keep it off the network.
const apiSpies: Array<{ mockRestore: () => void }> = [];
function stubProjectLoads() {
  const unreachable = () =>
    errAsync({ type: 'INTERNAL', message: 'not reachable in tests' } as never);
  apiSpies.push(
    spyOn(api, 'listThreads').mockImplementation(unreachable),
    spyOn(api, 'listBranches').mockImplementation(unreachable),
    spyOn(api, 'getGitStatuses').mockImplementation(unreachable),
    spyOn(threadsApi, 'listThreads').mockImplementation(unreachable),
    spyOn(projectsApi, 'listBranches').mockImplementation(unreachable),
    spyOn(gitApi, 'getGitStatuses').mockImplementation(unreachable),
  );
}
function restoreProjectLoads() {
  for (const spy of apiSpies.splice(0)) spy.mockRestore();
}

function syncAt(url: string) {
  const [pathname] = url.split('?');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[url]}>{children}</MemoryRouter>
  );
  renderHook(() => useThreadProjectSync(true, parseRoute(pathname!)), { wrapper });
}

beforeAll(stubProjectLoads);
afterAll(restoreProjectLoads);
// Let the loads the render started reach the stubs before the next test.
afterEach(flushAsyncUpdates);

describe('useThreadProjectSync — project scope on the threads start page', () => {
  beforeEach(() => {
    useProjectStore.setState({ selectedProjectId: null });
  });

  // The global selector shows one project: the start page is that project's,
  // so it opens its compose form instead of asking for a project.
  test('one picked project on `/` selects it', () => {
    syncAt('/?projects=p1');
    expect(useProjectStore.getState().selectedProjectId).toBe('p1');
  });

  test('several picked projects on `/` select none', () => {
    useProjectStore.setState({ selectedProjectId: 'p1' });
    syncAt('/?projects=p1,p2');
    expect(useProjectStore.getState().selectedProjectId).toBeNull();
  });

  test('no picked project on `/` selects none', () => {
    useProjectStore.setState({ selectedProjectId: 'p1' });
    syncAt('/');
    expect(useProjectStore.getState().selectedProjectId).toBeNull();
  });

  test('one picked project on a scoped view still selects it', () => {
    syncAt('/kanban?projects=p1');
    expect(useProjectStore.getState().selectedProjectId).toBe('p1');
  });

  // The grid leaves the selection as it is.
  test('the grid does not take the picked project', () => {
    syncAt('/grid?projects=p1');
    expect(useProjectStore.getState().selectedProjectId).toBeNull();
  });
});
