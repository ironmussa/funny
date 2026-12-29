/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The spec stage's host (openspec factory-spec-stage): the watcher's runner,
 * GitHub and push ports, as the spec writer (`roles/factory-spec.ts`) reaches
 * them; its threads through the role runner (`specRoleThreads`). Every thread
 * is the factory's enabler's, on their own runtime.
 */

import { err } from 'neverthrow';

import { createThreadWaits, ROLE_QUIET_ANSWER_MS } from '../../thread-waits/thread-waits.js';
import { sendPush } from '../../web-push.js';
import { createRoleRunner } from '../role-runner/index.js';
import type { FactorySpecHost, SpecTarget } from '../roles/index.js';
import type { createFactoryRunsRepository } from '../runs/index.js';
import { factoryStageAgent, getWatchedFactory, type WatchedFactory } from '../settings/index.js';
import { specRoleThreads } from './factory-role-threads.js';
import { type FactoryWatcherDeps } from './factory-watcher-state.js';

/** Where a factory's runs execute, or why they cannot now (`checkFactoryTarget`). */
type TargetOf = (
  factory: WatchedFactory,
) => Promise<{ mode: SpecTarget['mode']; repo: string } | { reason: string } | null>;

export function createSpecHost(
  d: FactoryWatcherDeps,
  runs: ReturnType<typeof createFactoryRunsRepository>,
  targetOf: TargetOf,
): FactorySpecHost {
  const waitThread = d.waitThread ?? createThreadWaits({ quietAnswerMs: ROLE_QUIET_ANSWER_MS });
  return {
    runs,
    target: async (run) => {
      if (run.issueNumber === null) return null;
      const factory = await getWatchedFactory(run.factoryId);
      if (!factory) return null;
      const target = await targetOf(factory);
      if (!target || 'reason' in target) return null;
      return {
        userId: factory.userId,
        projectId: factory.projectId,
        repo: target.repo,
        mode: target.mode,
        issueNumber: run.issueNumber,
        issueTitle: run.issueTitle ?? '',
        baseBranch: run.baseBranch ?? (factory.baseBranch || null),
      };
    },
    roles: (owner, runId) => createRoleRunner(specRoleThreads(d, owner, waitThread), { runId }),
    issueText: async (target) => {
      const reader = { repo: target.repo, ownerId: target.userId, projectId: target.projectId };
      const text = await d.github.issueText(reader, target.issueNumber);
      return text.isOk() ? text.value : null;
    },
    specAgent: async (run) => {
      const factory = await getWatchedFactory(run.factoryId);
      if (!factory) return err("The run's factory is gone.");
      return factoryStageAgent(factory, 'spec');
    },
    notify: (userId, notice) => (d.notify ?? sendPush)(userId, notice),
  };
}
