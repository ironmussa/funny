/**
 * An orchestrator's crew: the threads it started (openspec
 * orchestrator-crew-wake). The production wiring of its wake.
 */
import { log } from '../../lib/logger.js';
import { isActiveAccount } from '../account-state.js';
import type { RunnerPorts } from '../runner-thread-launcher.js';
import { postServerWake } from '../server-wakes.js';
import { onThreadStatusWrite } from '../thread-status-observer.js';
import { mayStartWork } from '../work-access.js';
import { createCrewStore, type CrewStoreError } from './crew-store.js';
import { createCrewWakes } from './crew-wakes.js';

const store = createCrewStore();

const logFailure = (message: string, threadId: string) => (error: CrewStoreError) =>
  log.warn(message, { namespace: 'crew-wake', threadId, error: error.message });

/**
 * Notes that an agent's thread started another one. Never fails the start: a
 * child that could not be noted is found with the next one its parent starts.
 */
export async function noteCrewChild(parentThreadId: string, childId: string): Promise<void> {
  await store
    .addChild(parentThreadId, childId)
    .mapErr(logFailure('Crew child could not be noted', parentThreadId));
}

/** The thread's owner wrote to it from funny: an orchestrator gets all its wakes again. */
export async function noteOwnerMessage(threadId: string): Promise<void> {
  await store
    .restoreWakes(threadId)
    .mapErr(logFailure('Crew wakes could not be restored', threadId));
}

/** Starts waking orchestrators; the answer stops it. */
export function startCrewWakes(ports: RunnerPorts): () => void {
  const wakes = createCrewWakes({
    store,
    mayStartWork: (userId, projectId) =>
      projectId ? mayStartWork(userId, projectId) : isActiveAccount(userId),
    deliver: async (userId, threadId, content) =>
      (await postServerWake(ports, { userId, threadId, content, source: 'crew' })).mapErr(
        (error) => error.message,
      ),
  });
  const unsubscribe = onThreadStatusWrite(({ threadId, to }) => {
    void wakes.statusWritten(threadId, to);
  });
  const stop = wakes.start();
  return () => {
    unsubscribe();
    stop();
  };
}
