/**
 * Cross-project factory lookup helpers for Pulse (`source === 'pulse'`) threads,
 * kept out of `factory-agent-tools.ts` so its file and function limits stay clean.
 */
import { eq } from 'drizzle-orm';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { factorySettings } from '../../../db/schema.js';
import type { FactoryRunView } from '../runs/index.js';

export interface UserFactoryRef {
  id: string;
  projectId: string;
}

export function listUserFactories<E>(
  userId: string,
  mapStorage: (error: Error) => E,
): ResultAsync<UserFactoryRef[], E> {
  return ResultAsync.fromPromise(
    db
      .select({ id: factorySettings.id, projectId: factorySettings.projectId })
      .from(factorySettings)
      .where(eq(factorySettings.userId, userId)),
    (error) => mapStorage(error instanceof Error ? error : new Error(String(error))),
  );
}

function resolveCrossProjectRun<E, R>(
  userId: string,
  runId: string,
  getRun: (id: string) => ResultAsync<FactoryRunView | null, R>,
  mapStorage: (error: Error) => E,
  mapRunError: (error: R) => E,
  notFound: E,
): ResultAsync<{ run: FactoryRunView; factoryId: string; projectId: string }, E> {
  return listUserFactories(userId, mapStorage).andThen((factories) => {
    const byId = new Map(factories.map((f) => [f.id, f.projectId]));
    return getRun(runId)
      .mapErr(mapRunError)
      .andThen((run) => {
        const runProjectId = run ? byId.get(run.factoryId) : undefined;
        return run && runProjectId
          ? okAsync({ run, factoryId: run.factoryId, projectId: runProjectId })
          : errAsync<{ run: FactoryRunView; factoryId: string; projectId: string }, E>(notFound);
      });
  });
}

export function resolveOwnedFactoryRun<E, R>(
  userId: string,
  projectId: string | null,
  runId: string,
  deps: {
    ownFactory: (userId: string, projectId: string) => ResultAsync<string | null, E>;
    getRun: (id: string) => ResultAsync<FactoryRunView | null, R>;
  },
  mapStorage: (error: Error) => E,
  mapRunError: (error: R) => E,
  notFound: E,
): ResultAsync<{ run: FactoryRunView; factoryId: string; projectId: string }, E> {
  if (projectId === null) {
    return resolveCrossProjectRun(userId, runId, deps.getRun, mapStorage, mapRunError, notFound);
  }
  return deps.ownFactory(userId, projectId).andThen((factoryId) =>
    factoryId
      ? deps
          .getRun(runId)
          .mapErr(mapRunError)
          .andThen((run) =>
            run && run.factoryId === factoryId
              ? okAsync({ run, factoryId, projectId })
              : errAsync(notFound),
          )
      : errAsync(notFound),
  );
}

export function listFactoryRunSummaries<E, R, Req extends { runId: string }, Summary>(
  factoryId: string,
  deps: {
    listRuns: (factoryId: string) => ResultAsync<FactoryRunView[], R>;
    syncRequest: (runId: string, run: FactoryRunView) => ResultAsync<unknown, R>;
    listRequests: (factoryId: string, limit: number) => ResultAsync<Req[], R>;
    relevant: (all: FactoryRunView[]) => FactoryRunView[];
    summarize: (run: FactoryRunView, latest: Req | undefined, all: FactoryRunView[]) => Summary;
  },
  mapError: (error: R) => E,
): ResultAsync<Summary[], E> {
  return deps
    .listRuns(factoryId)
    .mapErr(mapError)
    .andThen((all) => {
      const shown = deps.relevant(all);
      return ResultAsync.combine(shown.map((run) => deps.syncRequest(run.id, run).mapErr(mapError)))
        .andThen(() => deps.listRequests(factoryId, 200).mapErr(mapError))
        .map((requests) => {
          const latest = new Map<string, Req>();
          for (const item of requests) {
            if (!latest.has(item.runId)) latest.set(item.runId, item);
          }
          return shown.map((run) => deps.summarize(run, latest.get(run.id), all));
        });
    });
}
