/**
 * After a restart, each project's active threads are watched again on their
 * own: one project whose thread list fails does not stop the others (#818).
 */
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
import { mkdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import * as git from '@funny/core/git';
import { ok } from 'neverthrow';

import { rehydrateWatchers, stopWatching } from '../../services/git-watcher-service.js';
import { configureRemoteDataTransport } from '../../services/remote-data-channel.js';
import { resetServices, setServices } from '../../services/service-registry.js';
import { buildProject, createServiceProviderFake } from '../helpers/builders.js';

const ROOT = resolve(tmpdir(), `runtime-git-rehydrate-${process.pid}-${Date.now()}`);
const IDS = Array.from({ length: 12 }, (_, i) => `p-${i}`);
const pathOf = (projectId: string) => resolve(ROOT, projectId);

/** Checkouts whose git state is followed, in the order they were opened. */
let watched: string[];
let watchSpy: { mockRestore(): void };

function withProjects(ids: string[], listThreads: (projectId: string) => Promise<void>) {
  setServices(
    createServiceProviderFake({
      projects: {
        listProjects: async () => ids.map((id) => buildProject({ id, path: pathOf(id) })),
      },
    }),
  );
  configureRemoteDataTransport({
    async request(_type, body) {
      const { projectId } = body as { projectId: string };
      await listThreads(projectId);
      return {
        threads: [
          { id: `active-${projectId}`, userId: 'u-1', status: 'running', worktreePath: null },
        ],
      };
    },
  });
}

beforeAll(() => {
  for (const id of IDS) mkdirSync(resolve(pathOf(id), '.git'), { recursive: true });
});
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

beforeEach(() => {
  watched = [];
  watchSpy = spyOn(git, 'watchRepositoryAsync').mockImplementation((async (checkout: string) => {
    watched.push(checkout);
    return ok({ close: () => {} });
  }) as any);
});

afterEach(() => {
  for (const id of IDS) stopWatching(id, `active-${id}`);
  watchSpy.mockRestore();
  configureRemoteDataTransport(null);
  resetServices();
});

describe('rehydrateWatchers', () => {
  test('a project whose thread list fails does not stop the others', async () => {
    withProjects(['p-0', 'p-1'], async (projectId) => {
      if (projectId === 'p-0') throw new Error('Data request timed out');
    });
    await rehydrateWatchers().catch(() => {});
    await Bun.sleep(20);
    expect(watched).toEqual([pathOf('p-1')]);
  });

  test('a retry asks only for the project that failed and watches nothing twice', async () => {
    const asked: string[] = [];
    let away = true;
    withProjects(['p-0', 'p-1'], async (projectId) => {
      asked.push(projectId);
      if (projectId === 'p-0' && away) throw new Error('Data request timed out');
    });
    const done = new Set<string>();
    await expect(rehydrateWatchers(done)).rejects.toThrow('p-0: Data request timed out');
    away = false;
    await rehydrateWatchers(done);

    expect(asked).toEqual(['p-0', 'p-1', 'p-0']);
    expect(watched).toEqual([pathOf('p-1'), pathOf('p-0')]);
  });

  test('asks for the threads of at most four projects at the same time', async () => {
    let open = 0;
    let most = 0;
    withProjects(IDS, async () => {
      most = Math.max(most, ++open);
      await Bun.sleep(5);
      open--;
    });
    await rehydrateWatchers();
    expect(most).toBe(4);
    expect(watched).toHaveLength(IDS.length);
  });

  test('a stop while the lists are read registers no watcher', async () => {
    const controller = new AbortController();
    withProjects(['p-0', 'p-1'], async () => controller.abort());
    await rehydrateWatchers(new Set(), controller.signal);
    expect(watched).toEqual([]);
  });
});
