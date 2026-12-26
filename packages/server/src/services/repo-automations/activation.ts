/**
 * Turning an automation of the repository on and off (openspec
 * repo-automations, D10 and D11). A definition has one automation, whoever has
 * it on: another member takes it over once it is off, with its history and its
 * findings, so nothing it reported is reported again.
 *
 * Turning on approves the check that was shown. It is the only way to approve
 * one, and only a member's browser session reaches it.
 *
 * @domain subdomain: Automation
 * @domain type: app-service
 * @domain layer: application
 */

import { failure, type ApiFailure } from '@funny/api';
import { DEFAULT_AUTOMATION_PLACE } from '@funny/shared/contracts/automations';
import { DEFAULT_PERMISSION_MODE, DEFAULT_THREAD_MODE } from '@funny/shared/models';
import { nanoid } from 'nanoid';
import { err, ok, type Result } from 'neverthrow';

import type * as schema from '../../db/schema.js';
import { audit } from '../../lib/audit.js';
import type { ServerActivities } from '../activities/server-activities.js';
import { sandboxRefusal } from '../automation-sandbox.js';
import { rescheduleAutomation, runInProgress } from '../automation-scheduler.js';
import {
  approvalOf,
  checkVersionOf,
  columnsOf,
  type RepoDefinition,
  storedDefinition,
} from './definition.js';
import { versionColumns } from './follow.js';
import * as store from './store.js';

type Capability = 'steer' | 'manage';

/** What an automation gets once, when it is made. */
type NewColumns = 'id' | 'projectId' | 'createdAt' | 'updatedAt';

export interface ActivationDeps {
  activities: Pick<ServerActivities, 'recordServerActivity'>;
  /** Why the member may not do this in the project, or null. */
  refuse: (userId: string, projectId: string, capability: Capability) => Promise<ApiFailure | null>;
  nameOf: (userId: string) => Promise<string>;
}

const refusal = (status: 404 | 409, message: string) => err(failure(status, message, message));
const notFound = () => refusal(404, 'Not found');
const changedMeanwhile = () => refusal(409, 'It changed meanwhile: look at it again');

/** A definition that may be turned on now. */
function available(
  row: store.RepoAutomationRow,
  checkVersion: string,
): Result<RepoDefinition, ApiFailure> {
  if (row.removedAt !== null) return refusal(409, `${row.path} is no longer in the repository`);
  const definition = storedDefinition(row.definition);
  if (!definition) return refusal(409, `${row.path} is not valid: ${row.error ?? 'read it again'}`);
  if (checkVersionOf({ check: definition.check, runsIn: definition.runs_in }) !== checkVersion) {
    return refusal(409, 'What it runs changed since you opened it: look at it again');
  }
  return ok(definition);
}

/** The definition, for a member who may start work in its project. */
async function steerable(
  deps: ActivationDeps,
  userId: string,
  id: string,
): Promise<Result<store.RepoAutomationRow, ApiFailure>> {
  const row = await store.getDefinition(id);
  if (!row) return notFound();
  const refused = await deps.refuse(userId, row.projectId, 'steer');
  return refused ? err(refused) : ok(row);
}

/** Why `userId` cannot have the automation of a definition now, or null. */
async function heldByAnother(
  deps: ActivationDeps,
  userId: string,
  current: store.AutomationRow,
): Promise<string | null> {
  if (current.userId === userId) return null;
  if (current.enabled === 1) {
    return `${await deps.nameOf(current.userId)} has it on: it has to be turned off first`;
  }
  // Its thread and its check are on the other member's machine.
  return (await runInProgress(current.id)) ? 'Its last run has not ended yet' : null;
}

/** Give the definition's automation these values, making it the first time. Its id. */
async function giveTo(
  deps: ActivationDeps,
  userId: string,
  row: store.RepoAutomationRow,
  values: Omit<typeof schema.automations.$inferInsert, NewColumns>,
): Promise<Result<string, ApiFailure>> {
  const current = await store.automationOf(row.id);
  if (!current) {
    const now = new Date().toISOString();
    const id = nanoid();
    const added = await store.insertFollower({
      ...values,
      id,
      projectId: row.projectId,
      source: 'repo',
      repoAutomationId: row.id,
      mode: DEFAULT_THREAD_MODE,
      permissionMode: DEFAULT_PERMISSION_MODE,
      createdAt: now,
      updatedAt: now,
    });
    return added ? ok(id) : changedMeanwhile();
  }
  const held = await heldByAnother(deps, userId, current);
  if (held) return refusal(409, held);
  const same = { userId: current.userId, enabled: current.enabled, repoAutomationId: row.id };
  return (await store.updateWhile(current.id, same, values)) ? ok(current.id) : changedMeanwhile();
}

/** Turn a definition on as `userId`, or approve the check it has now. The automation's id. */
export async function turnOn(
  deps: ActivationDeps,
  userId: string,
  { id, checkVersion }: { id: string; checkVersion: string },
): Promise<Result<string, ApiFailure>> {
  const found = await steerable(deps, userId, id);
  if (found.isErr()) return err(found.error);
  const row = found.value;
  const usable = available(row, checkVersion);
  if (usable.isErr()) return err(usable.error);
  const { check, runs_in: runsIn } = usable.value;
  const columns = columnsOf(usable.value);
  const homeless = await sandboxRefusal({ userId, projectId: row.projectId, ...columns });
  if (homeless) return refusal(409, homeless);
  const given = await giveTo(deps, userId, row, {
    ...columns,
    ...versionColumns(row),
    approvedCheck: approvalOf({ check, runsIn }),
    enabled: 1,
    userId,
  });
  if (given.isErr()) return err(given.error);
  await rescheduleAutomation(given.value);
  audit({
    action: 'automation.check_approved',
    actorId: userId,
    detail: check?.command ?? 'no check',
    meta: {
      automationId: given.value,
      projectId: row.projectId,
      path: row.path,
      runsIn: runsIn ?? DEFAULT_AUTOMATION_PLACE,
    },
  });
  return ok(given.value);
}

/** Turn it off: its owner, or a member who manages the project. */
export async function turnOff(
  deps: ActivationDeps,
  userId: string,
  id: string,
): Promise<Result<void, ApiFailure>> {
  const found = await steerable(deps, userId, id);
  if (found.isErr()) return err(found.error);
  const row = found.value;
  const automation = await store.automationOf(row.id);
  if (!automation || automation.enabled === 0) return ok(undefined);
  const own = automation.userId === userId;
  if (!own) {
    const denied = await deps.refuse(userId, row.projectId, 'manage');
    if (denied) return err(denied);
  }
  const held = { userId: automation.userId, enabled: 1, repoAutomationId: row.id };
  if (!(await store.updateWhile(automation.id, held, { enabled: 0, nextRunAt: null }))) {
    return changedMeanwhile();
  }
  await rescheduleAutomation(automation.id);
  if (!own) {
    await deps.activities.recordServerActivity(
      {
        kind: 'automation.unscheduled',
        userId: automation.userId,
        projectId: automation.projectId,
        title: `Automation "${automation.name}" was turned off`,
        input: { automationId: automation.id, schedule: automation.schedule.slice(0, 256) },
        origin: 'system',
      },
      { ok: false, error: `${await deps.nameOf(userId)} turned it off` },
    );
  }
  return ok(undefined);
}
