/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * What a factory's stages allow their agents (`stages.<step>.secrets` and
 * `.network` of `.funny/factory.yaml`): read when a run starts, and kept on the
 * thread the stage works on (`threads.stage_environment`). The server delivers
 * secrets by that column, and the runner holds the agent to its network at
 * every start, a restart or the owner's own message included. No runner can
 * change it.
 */

import type { FactoryStageEnvironment } from '@funny/shared/contracts/factory-definition';
import { eq } from 'drizzle-orm';
import { err, ok, type Result } from 'neverthrow';

import { db } from '../../../db/index.js';
import { threads } from '../../../db/schema.js';
import type { StartedThread, StartThreadError } from '../../runner-thread-launcher.js';
import { flowReadsOf, loadFactoryDefinition, type FactoryFlowError } from '../flow/index.js';
import type { FactoryHost } from '../host/index.js';
import { wasReopened, type FactoryRunJob } from './factory-flow-runs-support.js';

/** The environment of each stage, by its step's id; null when the file limits none. */
export type StageEnvironments = Record<string, FactoryStageEnvironment> | null;

/**
 * The stages of the run's `.funny/factory.yaml`. A resumed run reads the commit
 * it recorded, so its limits do not change under it; one that recorded none
 * started without the file, and its threads keep the limits they have. A file that cannot be read
 * or is not valid starts no agent: the limits it sets are not known.
 */
export async function loadStageEnvironments(
  github: FactoryHost,
  job: FactoryRunJob,
): Promise<Result<StageEnvironments, FactoryFlowError>> {
  const resumed = job.run.flowSource !== null && !wasReopened(job);
  const commit = resumed ? job.run.definitionCommit : job.factory.definitionCommit;
  if (resumed && !commit) return ok(null);
  const { userId: ownerId, projectId } = job.factory;
  const loaded = await loadFactoryDefinition(
    flowReadsOf(github, { repo: job.repo, ownerId, projectId }),
    commit,
  );
  if (loaded.isErr()) return err({ kind: 'unavailable', message: loaded.error.message });
  if (loaded.value.status === 'invalid') {
    const errors = loaded.value.errors.join('; ');
    return err({ kind: 'unavailable', message: `invalid .funny/factory.yaml: ${errors}` });
  }
  return ok(loaded.value.definition?.stages ?? null);
}

/** Set what the thread's agent is allowed from its next start on. */
export async function setStageEnvironment(
  threadId: string,
  environment: FactoryStageEnvironment,
): Promise<void> {
  await db
    .update(threads)
    .set({ stageEnvironment: JSON.stringify(environment) })
    .where(eq(threads.id, threadId));
}

/**
 * A launched thread whose stage has an environment, once its row holds it. A
 * runner from before the column creates the thread without: its agent would run
 * unlimited, so the thread is stopped and the launch fails.
 */
export async function heldToStage(
  launched: Result<StartedThread, StartThreadError>,
  environment: FactoryStageEnvironment | undefined,
  abandon: (threadId: string) => Promise<void>,
): Promise<Result<StartedThread, StartThreadError>> {
  if (!environment || launched.isErr() || !launched.value.threadId) return launched;
  const { threadId } = launched.value;
  const [row] = await db
    .select({ stored: threads.stageEnvironment })
    .from(threads)
    .where(eq(threads.id, threadId));
  if (row?.stored) return launched;
  await abandon(threadId);
  return err({
    kind: 'runner-error',
    status: 409,
    message:
      'this runner is too old to hold an agent to the limits of its stage in .funny/factory.yaml: update it',
  });
}
