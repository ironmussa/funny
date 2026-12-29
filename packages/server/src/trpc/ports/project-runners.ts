/**
 * Which of the owner's runners serve one project (project-runner-binding), for
 * the `projectRunners` tRPC router. Only the project OWNER may read or change it
 * (404 for anyone else). Every write goes through the runner-scope writers,
 * and a runner that loses access has the project's running agents stopped;
 * its files stay on disk.
 *
 * Built per request: stopping agents needs the request's runner ports.
 */

import { failure, type ProjectRunnersPort } from '@funny/api';
import { errorMessage } from '@funny/shared/errors';
import { and, eq, inArray } from 'drizzle-orm';
import { err, ok } from 'neverthrow';

import { db } from '../../db/index.js';
import { threads } from '../../db/schema.js';
import { audit } from '../../lib/audit.js';
import { log } from '../../lib/logger.js';
import {
  serverActivities,
  type ServerActivities,
} from '../../services/activities/server-activities.js';
import * as projectRepo from '../../services/project-repository.js';
import {
  authorizedRunnerRequests,
  runnerActor,
  withRunnerFor,
} from '../../services/runner-access/index.js';
import { listRunnersByUser } from '../../services/runner-manager.js';
import type { RunnerPresencePort, RunnerRequestPort } from '../../services/runner-ports.js';
import {
  generalRunnerIdsForUser,
  getGeneralRunnerId,
  getProjectRunnerSettings,
  grantProjectRunner,
  mayBeGeneralRunner,
  revokeProjectRunner,
  servesWithoutGeneralRole,
  setGeneralRunner,
  setProjectDedicatedRunner,
  setProjectGithubToken,
} from '../../services/runner-scope.js';

type RunnerPorts = { requests?: RunnerRequestPort; presence?: RunnerPresencePort };

const ACTIVE_STATUSES = ['running', 'waiting', 'pending'];

/**
 * Stop the project's active agents on runners that just lost access.
 *
 * The identity signed into each stop is the PROJECT OWNER's, read from the
 * project row (never from the request). Each runner is certified for
 * ownership only (`owned-runner`): it has just lost project scope, so a
 * project-scoped certification would refuse the very cleanup we need. A
 * runner that is not the owner's is skipped and audited by `runner-access`.
 */
export async function stopProjectSessionsOnRunners(
  ports: RunnerPorts,
  projectId: string,
  runnerIds: string[],
  reason: 'runner-binding-changed' | 'runner-revoked' = 'runner-binding-changed',
  activities: Pick<ServerActivities, 'recordServerActivity'> = serverActivities,
): Promise<void> {
  if (!ports.requests || runnerIds.length === 0) return;
  const project = await projectRepo.getProject(projectId);
  if (!project) return;
  const active = await db
    .select({ id: threads.id, runnerId: threads.runnerId, title: threads.title })
    .from(threads)
    .where(
      and(
        eq(threads.projectId, projectId),
        inArray(threads.runnerId, runnerIds),
        inArray(threads.status, ACTIVE_STATUSES),
      ),
    );
  await stopThreads(ports.requests, ports.presence, project.userId, active, {
    projectId,
    reason,
    activities,
  });
}

interface ActiveThread {
  id: string;
  runnerId: string | null;
  title: string | null;
}

/** Stops the threads' agents as `userId`, on the runners they run on, and tells the user. */
async function stopThreads(
  requests: RunnerRequestPort,
  presence: RunnerPresencePort | undefined,
  userId: string,
  active: ActiveThread[],
  {
    projectId,
    reason,
    activities,
  }: {
    projectId: string | null;
    reason: 'runner-binding-changed' | 'runner-revoked';
    activities: Pick<ServerActivities, 'recordServerActivity'>;
  },
): Promise<void> {
  const owner = runnerActor({ userId });
  const sink = authorizedRunnerRequests(requests);
  const stopped: string[] = [];
  for (const t of active) {
    if (!t.runnerId) continue;
    const result = await withRunnerFor(
      owner,
      { kind: 'owned-runner', runnerId: t.runnerId },
      presence,
      async (actor, runner, proof) => {
        if (!(await sink.isAvailable(runner))) return;
        try {
          await sink.send(actor, runner, proof, {
            method: 'POST',
            path: `/api/threads/${t.id}/stop`,
            headers: { 'Content-Type': 'application/json' },
            body: null,
          });
          stopped.push(t.title || t.id);
        } catch (e) {
          log.warn('Failed to stop thread on revoked runner', {
            namespace: 'project-runner-settings',
            projectId,
            runnerId: runner.value,
            threadId: t.id,
            error: errorMessage(e),
          });
        }
      },
    );
    if (result.isErr()) {
      log.warn('Skipped stopping thread on a runner the project owner does not own', {
        namespace: 'project-runner-settings',
        projectId,
        runnerId: t.runnerId,
        threadId: t.id,
      });
    }
  }
  // The owner is told which agents the binding change stopped (track-funny-actions).
  if (stopped.length > 0) {
    await activities.recordServerActivity(
      {
        kind: 'agents.stopped',
        userId,
        projectId,
        title:
          stopped.length === 1
            ? 'Stopped 1 agent: its runner no longer serves this project'
            : `Stopped ${stopped.length} agents: their runner no longer serves this project`,
        input: { reason },
        origin: 'implicit',
      },
      {
        ok: true,
        effects: stopped.map((target) => ({ effect: 'agent-stopped' as const, target })),
      },
    );
  }
}

/**
 * Stop the agents another general runner may no longer run once `chosen` is the
 * user's general runner. BEFORE the change, while those runners may still record
 * that their threads stopped.
 */
async function stopWorkOfOtherGeneralRunners(
  { requests, presence }: RunnerPorts,
  userId: string,
  chosen: string,
): Promise<void> {
  if (!requests) return;
  const losing = (await generalRunnerIdsForUser(userId)).filter((id) => id !== chosen);
  if (losing.length === 0) return;
  const active = await db
    .select({
      id: threads.id,
      runnerId: threads.runnerId,
      title: threads.title,
      projectId: threads.projectId,
    })
    .from(threads)
    .where(
      and(
        eq(threads.userId, userId),
        inArray(threads.runnerId, losing),
        inArray(threads.status, ACTIVE_STATUSES),
      ),
    );
  const stopped: ActiveThread[] = [];
  for (const thread of active) {
    if (!thread.runnerId) continue;
    if (await servesWithoutGeneralRole(thread.runnerId, thread.projectId)) continue;
    stopped.push(thread);
  }
  await stopThreads(requests, presence, userId, stopped, {
    projectId: null,
    reason: 'runner-binding-changed',
    activities: serverActivities,
  });
}

const projectNotFound = () => err(failure(404, 'Project not found'));
const runnerNotFound = () => err(failure(404, 'Runner not found'));

async function isProjectOwner(projectId: string, userId: string): Promise<boolean> {
  const project = await projectRepo.getProject(projectId);
  return !!project && project.userId === userId;
}

async function currentSettings(projectId: string) {
  const settings = await getProjectRunnerSettings(projectId);
  return settings ? ok(settings) : projectNotFound();
}

export function createProjectRunnersPort(ports: RunnerPorts): ProjectRunnersPort {
  return {
    async settings(userId, projectId) {
      if (!(await isProjectOwner(projectId, userId))) return projectNotFound();
      const settings = await getProjectRunnerSettings(projectId);
      if (!settings) return projectNotFound();
      return ok({
        ...settings,
        generalRunnerId: await getGeneralRunnerId(userId),
        runners: await listRunnersByUser(userId),
      });
    },

    async update(userId, projectId, { dedicatedRunnerId, githubToken }) {
      if (!(await isProjectOwner(projectId, userId))) return projectNotFound();
      if (dedicatedRunnerId !== undefined) {
        const result = await setProjectDedicatedRunner(projectId, userId, dedicatedRunnerId);
        if (!result.ok) return runnerNotFound();
        audit({
          action: 'project.runner_binding_changed',
          actorId: userId,
          detail: `project ${projectId} dedicated runner → ${dedicatedRunnerId ?? 'general'}`,
          meta: { projectId, dedicatedRunnerId, revoked: result.revokedRunnerIds },
        });
        await stopProjectSessionsOnRunners(ports, projectId, result.revokedRunnerIds);
      }
      if (githubToken !== undefined) await setProjectGithubToken(projectId, githubToken);
      return currentSettings(projectId);
    },

    async grant(userId, projectId, runnerId) {
      if (!(await isProjectOwner(projectId, userId))) return projectNotFound();
      if (!(await grantProjectRunner(projectId, userId, runnerId))) return runnerNotFound();
      return currentSettings(projectId);
    },

    async revoke(userId, projectId, runnerId) {
      if (!(await isProjectOwner(projectId, userId))) return projectNotFound();
      const result = await revokeProjectRunner(projectId, userId, runnerId);
      if (!result.ok) return projectNotFound();
      if (result.lostAccess) await stopProjectSessionsOnRunners(ports, projectId, [runnerId]);
      return currentSettings(projectId);
    },

    async setGeneralRunner(userId, runnerId) {
      if (runnerId) {
        if (!(await mayBeGeneralRunner(userId, runnerId))) return runnerNotFound();
        await stopWorkOfOtherGeneralRunners(ports, userId, runnerId);
      }
      if (!(await setGeneralRunner(userId, runnerId))) return runnerNotFound();
      return ok({ generalRunnerId: runnerId });
    },
  };
}
