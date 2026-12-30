import type {
  Automation,
  CreateAutomationRequest,
  RunTriageStatus,
  UpdateAutomationRequest,
} from '@funny/shared';
import type { RepoAutomation, RepoAutomations } from '@funny/shared/contracts/automations';
import type { DomainError } from '@funny/shared/errors';
import { errAsync, ResultAsync } from 'neverthrow';

import i18n from '@/i18n/config';
import { automationsApi } from '@/lib/api/automations';
import { clientComposition } from '@/platform/client-composition';

import type { DataLayer } from '../data-layer';
import { optimisticWrite } from '../optimistic-write';
import { getDataLayer } from '../runtime';
import { keepRepoAutomations, refreshRepoAutomations } from './repository';
import { getAutomationsData, getInboxData, getRunsData } from './store';

/**
 * Automation writes. Edits, deletes and triage are optimistic and roll back
 * with a toast; creating needs the server's id, so the new automation
 * appears when the server answers, at the top of its project.
 */

const FAILURE_KEY = 'errors.automationUpdateFailed';

function missing(kind: string, id: string): ResultAsync<never, DomainError> {
  return errAsync({ type: 'NOT_FOUND', message: `${kind} ${id} is not loaded` });
}

/** Tell the user that a write failed, and pass the error on. */
function toastError(messageKey: string, error: DomainError): DomainError {
  clientComposition.platform.effects.emit({
    type: 'toast',
    level: 'error',
    message: i18n.t(messageKey),
    description: error.friendlyMessage ?? i18n.t(`errors.generic.${error.type}`),
  });
  return error;
}

/** Confirm that one was turned on or off, or its change approved, once the server did it. */
function toastState(state: 'on' | 'off' | 'approved', name: string): void {
  clientComposition.platform.effects.emit({
    type: 'toast',
    level: 'success',
    message: i18n.t(`toast.automationState.${state}`, { name }),
  });
}

export function createAutomation(
  request: CreateAutomationRequest,
  layer: DataLayer = getDataLayer(),
): ResultAsync<Automation, DomainError> {
  const data = getAutomationsData(layer);
  return automationsApi
    .createAutomation(request)
    .map((automation) => {
      const top = Math.min(0, ...data.position.values());
      data.position.set(automation.id, top - 1);
      data.upsert([automation]);
      return automation;
    })
    .mapErr((error) => toastError('errors.automationCreateFailed', error));
}

export function updateAutomation(
  automationId: string,
  fields: UpdateAutomationRequest,
  layer: DataLayer = getDataLayer(),
): ResultAsync<Automation, DomainError> {
  const data = getAutomationsData(layer);
  if (!data.collection.has(automationId)) return missing('Automation', automationId);
  return optimisticWrite({
    entity: 'automations',
    operation: 'update',
    apply: () =>
      data.collection.update(automationId, (draft) => {
        Object.assign(draft, fields);
      }),
    persist: () => automationsApi.updateAutomation(automationId, fields),
    confirm: (automation) => {
      data.upsert([automation]);
      if (automation.source === 'repo') refreshRepoAutomations(layer);
    },
    failureMessageKey: FAILURE_KEY,
  });
}

/** Turn on or off one made in funny. A toast confirms it once the server accepted it. */
export function setAutomationEnabled(
  { id, name }: Pick<Automation, 'id' | 'name'>,
  enabled: boolean,
  layer: DataLayer = getDataLayer(),
): ResultAsync<Automation, DomainError> {
  return updateAutomation(id, { enabled }, layer).map((automation) => {
    toastState(enabled ? 'on' : 'off', name);
    return automation;
  });
}

export function deleteAutomation(
  automationId: string,
  layer: DataLayer = getDataLayer(),
): ResultAsync<unknown, DomainError> {
  const data = getAutomationsData(layer);
  if (!data.collection.has(automationId)) return missing('Automation', automationId);
  return optimisticWrite({
    entity: 'automations',
    operation: 'delete',
    apply: () => data.collection.delete(automationId),
    persist: () => automationsApi.deleteAutomation(automationId),
    confirm: () => {
      data.remove([automationId]);
      refreshRepoAutomations(layer);
    },
    failureMessageKey: FAILURE_KEY,
  });
}

/** Start a run now; the run shows up through the realtime run events.
 *  A toast confirms the start once the server accepted it. */
export function triggerAutomation(
  automationId: string,
  name?: string,
): ResultAsync<unknown, DomainError> {
  return automationsApi
    .triggerAutomation(automationId)
    .map((value) => {
      clientComposition.platform.effects.emit({
        type: 'toast',
        level: 'success',
        message: i18n.t('toast.automationTriggered', {
          name: name ?? getAutomationsData(getDataLayer()).collection.get(automationId)?.name ?? '',
        }),
      });
      return value;
    })
    .mapErr((error) => toastError('errors.automationTriggerFailed', error));
}

function writeTriage(
  runId: string,
  triageStatus: RunTriageStatus,
  layer: DataLayer,
): ResultAsync<unknown, DomainError> {
  const inbox = getInboxData(layer);
  if (!inbox.collection.has(runId)) return missing('Run', runId);
  return optimisticWrite({
    entity: 'automation-inbox',
    operation: 'triage',
    apply: () =>
      inbox.collection.update(runId, (draft) => {
        draft.run = { ...draft.run, triageStatus };
      }),
    persist: () => automationsApi.triageRun(runId, triageStatus),
    confirm: () => {
      inbox.patch(runId, (row) => ({ ...row, run: { ...row.run, triageStatus } }));
      getRunsData(layer).patch(runId, (run) => ({ ...run, triageStatus }));
    },
    failureMessageKey: FAILURE_KEY,
  });
}

/** The server marked it reviewed together with what the user asked for. */
function keepReviewed(runId: string, layer: DataLayer): void {
  const reviewed = <T extends { triageStatus: RunTriageStatus }>(run: T): T =>
    run.triageStatus === 'pending' ? { ...run, triageStatus: 'reviewed' } : run;
  getInboxData(layer).patch(runId, (row) => ({ ...row, run: reviewed(row.run) }));
  getRunsData(layer).patch(runId, reviewed);
}

/**
 * Run the automation of a failed run again; the failed one becomes reviewed.
 * Answers the run to open: the new one, or the one already in progress.
 */
export function runAgain(
  runId: string,
  name: string,
  layer: DataLayer = getDataLayer(),
): ResultAsync<{ runId: string; threadId?: string; inProgress: boolean }, DomainError> {
  return automationsApi
    .runAgain(runId)
    .map((started) => {
      keepReviewed(runId, layer);
      clientComposition.platform.effects.emit({
        type: 'toast',
        level: 'success',
        message: i18n.t(
          started.inProgress ? 'toast.automationInProgress' : 'toast.automationTriggered',
          { name },
        ),
      });
      return started;
    })
    .mapErr((error) => toastError('errors.automationTriggerFailed', error));
}

/** Open the issues a failed run could not open. Its end arrives as a run's event. */
export function retryRunIssues(runId: string): ResultAsync<unknown, DomainError> {
  return automationsApi
    .retryRunIssues(runId)
    .mapErr((error) => toastError('errors.automationRetryIssuesFailed', error));
}

/** Say what happened to the runs: a triaged run leaves the inbox's list. */
function toastTriaged(triageStatus: RunTriageStatus, count: number): void {
  if (count === 0) return;
  clientComposition.platform.effects.emit({
    type: 'toast',
    level: 'success',
    message: i18n.t(`toast.automationRunsTriaged.${triageStatus}`, { count }),
  });
}

/** Mark an inbox run reviewed or dismissed (or back to pending).
 *  A toast confirms it once the server accepted it. */
export function triageRun(
  runId: string,
  triageStatus: RunTriageStatus,
  layer: DataLayer = getDataLayer(),
): ResultAsync<unknown, DomainError> {
  return writeTriage(runId, triageStatus, layer).map((done) => {
    toastTriaged(triageStatus, 1);
    return done;
  });
}

/** Triage several inbox runs at once (the inbox's selection). Each run is
 *  its own optimistic write, so one failure rolls back only that run. One
 *  toast counts the runs that were changed. */
export function triageRuns(
  runIds: readonly string[],
  triageStatus: RunTriageStatus,
  layer: DataLayer = getDataLayer(),
): ResultAsync<unknown[], DomainError[]> {
  return ResultAsync.combineWithAllErrors(
    runIds.map((runId) => writeTriage(runId, triageStatus, layer)),
  )
    .map((done) => {
      toastTriaged(triageStatus, done.length);
      return done;
    })
    .mapErr((errors) => {
      toastTriaged(triageStatus, runIds.length - errors.length);
      return errors;
    });
}

/** Have the server read the repository now. */
export function checkRepository(
  projectId: string,
  layer: DataLayer = getDataLayer(),
): ResultAsync<RepoAutomations, DomainError> {
  return automationsApi
    .checkRepository(projectId)
    .map((found) => {
      keepRepoAutomations(layer, projectId, found);
      return found;
    })
    .mapErr((error) => toastError('errors.automationRepositoryFailed', error));
}

/** Turn one on as the caller, or approve the check it is shown with. */
export function turnOnRepoAutomation(
  {
    id,
    checkVersion,
    awaitsApproval,
  }: Pick<RepoAutomation, 'id' | 'checkVersion'> & Partial<Pick<RepoAutomation, 'awaitsApproval'>>,
  layer: DataLayer = getDataLayer(),
): ResultAsync<Automation, DomainError> {
  return automationsApi
    .turnOnAutomation({ id, checkVersion })
    .map((automation) => {
      getAutomationsData(layer).upsert([automation]);
      refreshRepoAutomations(layer);
      toastState(awaitsApproval ? 'approved' : 'on', automation.name);
      return automation;
    })
    .mapErr((error) => {
      // It changed, or another member has it: show what it is now.
      refreshRepoAutomations(layer);
      return toastError('errors.automationTurnOnFailed', error);
    });
}

export function turnOffRepoAutomation(
  { id, automationId, definition }: Pick<RepoAutomation, 'id' | 'automationId' | 'definition'>,
  layer: DataLayer = getDataLayer(),
): ResultAsync<unknown, DomainError> {
  return automationsApi
    .turnOffAutomation(id)
    .map((done) => {
      if (automationId) {
        getAutomationsData(layer).patch(automationId, (row) => ({
          ...row,
          enabled: false,
          nextRunAt: undefined,
        }));
      }
      refreshRepoAutomations(layer);
      toastState('off', definition?.name ?? id);
      return done;
    })
    .mapErr((error) => toastError('errors.automationUpdateFailed', error));
}

/** Offer the caller's automation as a file of the repository. Answers its pull request. */
export function saveToRepository(
  automationId: string,
  definitionId: string,
  layer: DataLayer = getDataLayer(),
): ResultAsync<string, DomainError> {
  return automationsApi
    .saveToRepository({ id: automationId, definitionId })
    .map(({ url }) => {
      getAutomationsData(layer).patch(automationId, (row) => ({ ...row, pendingPullRequest: url }));
      return url;
    })
    .mapErr((error) => toastError('errors.automationSaveFailed', error));
}
