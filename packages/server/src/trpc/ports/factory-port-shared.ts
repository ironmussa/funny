/**
 * What the `factory` tRPC port's parts share (`factory.ts`): its
 * repositories and services, the caller's factory lookups, and how service
 * errors become API failures.
 */

import { failure, type ApiFailure } from '@funny/api';
import type {
  FactoryAccountLimitPause,
  FactorySettings,
  FactoryUsageHold,
} from '@funny/shared/contracts/factory';
import { errorMessage } from '@funny/shared/errors';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { log } from '../../lib/logger.js';
import {
  accountUsageHold,
  createFactoryApprovalRequestsRepository,
  createFactoryQueue,
  type FactoryQueueError,
  createFactoryRunControl,
  type FactoryRunControlError,
  type KeptWorktree,
  rescheduleFactory,
} from '../../services/factory/engine/index.js';
import {
  createFactoryIncidentsRepository,
  publicIncident,
} from '../../services/factory/roles/index.js';
import {
  createAccountPausesRepository,
  createFactoryRunsRepository,
  type AccountPause,
} from '../../services/factory/runs/index.js';
import {
  applyDefinitionToView,
  setFactoryBlocked,
  createFactorySettingsService,
  type FactorySettingsError,
  withStageAgentViews,
} from '../../services/factory/settings/index.js';

const STATUS: Record<'not-found' | 'forbidden' | 'invalid' | 'storage', 400 | 403 | 404 | 500> = {
  'not-found': 404,
  forbidden: 403,
  invalid: 400,
  storage: 500,
};

export function settingsFailure(error: FactorySettingsError): ApiFailure {
  if (error.kind === 'storage') {
    log.error('Factory settings storage failure', { namespace: 'factory', error: error.message });
    return failure(500, 'Internal error');
  }
  if (error.kind === 'flow-not-ready') {
    return {
      status: 409,
      message: error.message,
      friendlyMessage: error.message,
      code: 'flow-not-ready',
    };
  }
  if (error.kind === 'flow-not-checked') {
    return {
      status: 503,
      message: error.message,
      friendlyMessage: error.message,
      code: 'flow-not-checked',
    };
  }
  return failure(STATUS[error.kind], error.message);
}

/**
 * A run control's failure. A retry refused for the unsaved work of the run's
 * earlier worktrees carries them, so the member's retry can offer to discard
 * them (an agent's control only sees the 409).
 */
export type RunControlFailure = ApiFailure & { unsavedWork?: KeptWorktree[] };

export function controlFailure(error: FactoryRunControlError): RunControlFailure {
  if (error.kind === 'storage') return storageFailure(error);
  if (error.kind === 'github') return failure(502, error.message);
  if (error.kind === 'unsaved-work') {
    return { ...failure(409, error.message), unsavedWork: error.worktrees };
  }
  return failure(error.kind === 'not-found' ? 404 : 409, error.message);
}

export function queueFailure(error: FactoryQueueError): ApiFailure {
  switch (error.kind) {
    case 'storage':
      return storageFailure(error);
    case 'not-found':
      return failure(404, error.message);
    case 'invalid-flow':
    case 'invalid':
      return failure(400, error.message);
    default:
      // paused / cannot-work: the factory exists but cannot take a send now.
      return failure(409, error.message);
  }
}

export const storageFailure = (error: { message: string }) => {
  log.error('Factory runs storage failure', { namespace: 'factory', error: error.message });
  return failure(500, 'Internal error');
};

/** Pick up a saved change in the running watcher; best-effort (it may not be running). */
export async function reschedule(factoryId: string, projectId: string): Promise<void> {
  await rescheduleFactory(factoryId).catch((cause: unknown) =>
    log.error('Failed to reschedule factory', {
      namespace: 'factory',
      projectId,
      error: errorMessage(cause),
    }),
  );
}

/** The repositories and services the factory port acts through. */
export interface FactoryPortDeps {
  settings: ReturnType<typeof createFactorySettingsService>;
  runs: ReturnType<typeof createFactoryRunsRepository>;
  control: ReturnType<typeof createFactoryRunControl>;
  queue: ReturnType<typeof createFactoryQueue>;
  incidents: ReturnType<typeof createFactoryIncidentsRepository>;
  /** Whether the member may write to `repo` now, with their own access; null when it cannot be said. */
  mayWriteRepo(
    member: { userId: string; projectId: string },
    repo: string,
  ): Promise<boolean | null>;
  requests: ReturnType<typeof createFactoryApprovalRequestsRepository>;
  /** The account usage limit pauses (openspec factory-account-limit-pause). */
  accountPauses: ReturnType<typeof createAccountPausesRepository>;
}

/** A member's open pause as the settings show it: the latest reset of their providers'. */
export function publicAccountPause(open: AccountPause[]): FactoryAccountLimitPause | null {
  const [latest] = [...open].sort((a, b) => (b.resetsAt ?? '').localeCompare(a.resetsAt ?? ''));
  if (!latest) return null;
  return {
    state: latest.state,
    resetsAt: latest.resetsAt,
    window: latest.window,
    openedAt: latest.openedAt,
  };
}

/**
 * The account usage that keeps a running factory from admitting new runs, as
 * the settings show it: not while an account-limit pause, which says more, does.
 */
export async function shownUsageHold(
  userId: string,
  view: Pick<FactorySettings, 'projectId' | 'enabled' | 'usageHoldPercent'>,
  accountLimit: FactoryAccountLimitPause | null,
): Promise<FactoryUsageHold | null> {
  return accountLimit ? null : accountUsageHold({ ...view, userId });
}

/** The caller's factory lookups, as API results. */
export function factoryScope({ settings, incidents, queue, accountPauses }: FactoryPortDeps) {
  /** The caller's factory for the project; 404 with `missing` when they have none. */
  const factoryOf = (userId: string, projectId: string, missing: string) =>
    settings
      .factoryId(userId, projectId)
      .mapErr(settingsFailure)
      .andThen((factoryId) =>
        factoryId ? okAsync(factoryId) : errAsync<string, ApiFailure>(failure(404, missing)),
      );
  const ownFactory = (userId: string, projectId: string) =>
    factoryOf(userId, projectId, 'Run not found');
  const ownFactoryOr = factoryOf;
  const configured = (userId: string, projectId: string) =>
    factoryOf(userId, projectId, 'Set up the issue factory first.');

  /** The caller's settings with the incident that pauses their factory, when one does. */
  const settingsWithIncident = (userId: string, projectId: string) =>
    settings
      .get(userId, projectId)
      .mapErr(settingsFailure)
      .andThen((view) => {
        if (!view) return okAsync(null);
        return settings
          .factoryId(userId, projectId)
          .mapErr(settingsFailure)
          .andThen((factoryId) =>
            ResultAsync.combine([
              factoryId
                ? incidents.activeForFactory(factoryId).mapErr(storageFailure)
                : okAsync(null),
              settings.overriddenFields(userId, projectId).mapErr(settingsFailure),
              ResultAsync.fromSafePromise(queue.readDefinition(factoryId, projectId, userId)),
              accountPauses.activeForUser(userId).mapErr(storageFailure),
            ]),
          )
          .map(async ([incident, overridden, loaded, paused]) => {
            const resolved = applyDefinitionToView(view, overridden, loaded);
            const accountLimit = publicAccountPause(paused);
            return {
              ...resolved,
              incident: incident ? publicIncident(incident) : null,
              accountLimit,
              usageHold: await shownUsageHold(userId, resolved, accountLimit),
            };
          })
          .andThen((answer) => ResultAsync.fromSafePromise(withStageAgentViews(answer)));
      });

  /**
   * After a member lifted what held the factory (an incident, the account
   * limit): the reason the watcher wrote is cleared, the next tick writes what
   * holds now, and the settings are answered as they are afterwards.
   */
  const unblockedSettings = (factoryId: string, userId: string, projectId: string) =>
    ResultAsync.fromSafePromise(
      setFactoryBlocked(factoryId, null).then(() => reschedule(factoryId, projectId)),
    )
      .andThen(() => settingsWithIncident(userId, projectId))
      .andThen((view) =>
        view ? okAsync(view) : errAsync<never, ApiFailure>(failure(404, 'Factory not found')),
      );

  return {
    factoryOf,
    ownFactory,
    ownFactoryOr,
    configured,
    settingsWithIncident,
    unblockedSettings,
  };
}

export type FactoryScope = ReturnType<typeof factoryScope>;
