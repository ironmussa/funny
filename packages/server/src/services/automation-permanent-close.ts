/**
 * Closing the permanent issue of an automation once every sub-issue of it is
 * closed (openspec repo-automations, D7). The scheduler's hourly sweep does
 * it, whether the automation is on or not and without the issue factory.
 *
 * A run may hang a new issue meanwhile, in this process or another, and the
 * host has no conditional write. So each side writes first and reads the
 * other's write after: the sweep closes and then reads the sub-issues again,
 * a run hangs its issue and then reads whether the parent is open (`hang` in
 * `automation-issues.ts`). Whichever is last opens the parent again.
 *
 * @domain subdomain: Automation
 * @domain type: app-service
 * @domain layer: application
 */

import { errorMessage } from '@funny/shared/errors';
import { err, ok, type Result } from 'neverthrow';

import { log } from '../lib/logger.js';
import {
  type Automation,
  type AutomationIssuesDeps,
  hostFailed,
  isGone,
  reach,
  type Repository,
  unsettledCloses,
} from './automation-issues.js';
import { claimPermanentClose, listAutomations } from './automation-repository.js';
import type { SubIssues } from './factory/host/index.js';

const ns = 'automation';

/** The issue to look at, and what this sweep does it with. */
interface Parent {
  repository: Repository;
  subIssues: SubIssues;
  number: number;
}

/** Whether it has sub-issues and all are closed. An error when not all could be read. */
async function allClosed({ repository, subIssues, number }: Parent) {
  const subs = await subIssues.list(repository.reader, number);
  return subs
    .map((all) => all.length > 0 && all.every(({ state }) => state === 'closed'))
    .mapErr(hostFailed);
}

async function recordClosed({ repository, number }: Parent): Promise<void> {
  const { automation, deps } = repository;
  await deps.recordClose(automation, number);
  // A run may have left its own mark while this was recorded: that one stays.
  if (unsettledCloses.get(automation.id) === 'close') unsettledCloses.delete(automation.id);
  log.info('Closed the permanent issue of an automation: its sub-issues are closed', {
    namespace: ns,
    automationId: automation.id,
    issue: number,
  });
}

async function openAgain({ repository, number }: Parent): Promise<Result<void, string>> {
  const { automation, host, reader } = repository;
  const reopened = await host.reopenIssue(reader, number);
  if (reopened.isErr()) return err(hostFailed(reopened.error));
  unsettledCloses.delete(automation.id);
  return ok(undefined);
}

/** A closed issue: left as it is, unless funny closed it and could not finish. */
async function settleClosed(parent: Parent): Promise<Result<void, string>> {
  const { id } = parent.repository.automation;
  const unsettled = unsettledCloses.get(id);
  if (!unsettled) return ok(undefined);
  const done = await allClosed(parent);
  if (done.isErr()) return err(done.error);
  if (!done.value) return openAgain(parent);
  if (unsettled === 'close') await recordClosed(parent);
  else unsettledCloses.delete(id);
  return ok(undefined);
}

/** An open issue: closed when nothing under it is open, before and after the close. */
async function closeOpen(parent: Parent, at: string): Promise<Result<void, string>> {
  const { repository, number } = parent;
  const { automation, host, reader } = repository;
  // It is open: whatever an earlier sweep or run could not finish is.
  unsettledCloses.delete(automation.id);
  const done = await allClosed(parent);
  if (done.isErr()) return err(done.error);
  if (!done.value || !host.closeIssue) return ok(undefined);
  if (!(await claimPermanentClose(automation.id, number, at))) return ok(undefined);
  unsettledCloses.set(automation.id, 'close');
  const closed = await host.closeIssue(reader, number);
  if (closed.isErr()) return err(hostFailed(closed.error));
  const still = await allClosed(parent);
  if (still.isOk() && still.value) {
    await recordClosed(parent);
    return ok(undefined);
  }
  const reopened = await openAgain(parent);
  return reopened.andThen(() => still.map(() => undefined));
}

async function closeIfDone(
  deps: AutomationIssuesDeps,
  automation: Automation,
  number: number,
  at: string,
): Promise<Result<void, string>> {
  const reached = await reach(deps, automation);
  if (reached.isErr()) return err(reached.error);
  const repository = reached.value;
  const { host, reader } = repository;
  if (!host.subIssues) return ok(undefined);
  const parent = { repository, subIssues: host.subIssues, number };
  const found = await host.getIssue(reader, number);
  if (found.isErr()) return isGone(found.error) ? ok(undefined) : err(hostFailed(found.error));
  return found.value.state === 'closed' ? settleClosed(parent) : closeOpen(parent, at);
}

/**
 * Close every permanent issue whose sub-issues are all closed. What fails for
 * one automation is logged, and looked at again by the next sweep. `at` is
 * when this sweep started.
 */
export async function closeFinishedPermanentIssues(
  deps: AutomationIssuesDeps,
  at: Date,
): Promise<void> {
  if (!deps.host()?.subIssues) return;
  for (const automation of await listAutomations()) {
    if (automation.permanentIssue === null) continue;
    const fields = {
      namespace: ns,
      automationId: automation.id,
      issue: automation.permanentIssue,
    };
    try {
      const looked = await closeIfDone(
        deps,
        automation,
        automation.permanentIssue,
        at.toISOString(),
      );
      if (looked.isOk()) continue;
      log.warn('Could not close the permanent issue of an automation', {
        ...fields,
        error: looked.error,
      });
    } catch (cause) {
      log.warn('Could not close the permanent issue of an automation', {
        ...fields,
        error: errorMessage(cause),
      });
    }
  }
}
