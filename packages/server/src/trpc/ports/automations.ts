/**
 * Automations on the server's DB, for both `/api/automations` (REST) and the
 * `automations` tRPC router. Every write keeps the server-owned scheduler in
 * sync (services/automation-scheduler.ts), and manual triggers dispatch
 * through it to the owner's runner.
 *
 * Every method takes the caller's `userId`; the tenant filters below are never
 * conditional (Security ME-5).
 */

import { failure, type ApiFailure, type AutomationsPort } from '@funny/api';
import type {
  AgentModel,
  AgentProvider,
  Automation,
  AutomationIssueFactoryRun,
  AutomationRun,
  AutomationRunIssue,
  AutomationSource,
  EffortLevel,
  InboxAutomation,
  InboxItem,
  InboxThread,
  PermissionMode,
  ThreadMode,
} from '@funny/shared';
import {
  AUTOMATION_RUN_FAILURES,
  automationCheck,
  automationPlace,
  DEFAULT_AUTOMATION_PLACE,
  type UpdateAutomationRequest,
} from '@funny/shared/contracts/automations';
import {
  decodeFactoryRunReason,
  isFactoryRunInDelivery,
} from '@funny/shared/contracts/factory-run-vocabulary';
import {
  DEFAULT_MODEL,
  DEFAULT_PROVIDER,
  DEFAULT_THREAD_MODE,
  DEFAULT_PERMISSION_MODE,
} from '@funny/shared/models';
import { eq, and, desc, inArray, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { err, ok, type Result } from 'neverthrow';

import { db } from '../../db/index.js';
import { automations, automationRuns, threads } from '../../db/schema.js';
import { readCheck, startCheck } from '../../services/automation-check-client.js';
import { storedCheck } from '../../services/automation-checks-stored.js';
import {
  type DecidedFinding,
  decidedFindings,
  forgetFindings,
  runsWithUndecidedFindings,
} from '../../services/automation-findings-store.js';
import { findingsOf } from '../../services/automation-findings.js';
import { findingId, storedIssues } from '../../services/automation-issue-answer.js';
import { retryIssues, runAgain } from '../../services/automation-recovery.js';
import {
  type AutomationRowUpdate,
  latestCompletedRuns,
} from '../../services/automation-repository.js';
import { modelRefusal, providerRefusal, scheduleRefusal } from '../../services/automation-rules.js';
import { type PlacedAutomation, sandboxRefusal } from '../../services/automation-sandbox.js';
import {
  automationRunnerPorts,
  rescheduleAutomation,
  runAutomation,
  unscheduleAutomation,
} from '../../services/automation-scheduler.js';
import { createFactoryRunsRepository } from '../../services/factory/runs/index.js';
import {
  repoAutomationsOf,
  saveToRepository,
  syncNow,
  turnOffRepoAutomation,
  turnOnRepoAutomation,
} from '../../services/repo-automations/index.js';
import { getDefinition } from '../../services/repo-automations/store.js';
import { definedFields } from './defined-fields.js';
import { requireSteerableProject, requireVisibleProject } from './project-gate.js';

// ── Rows → contract types ────────────────────────────────────────
// The columns are plain text/integer; these are the one place they become the
// contract's booleans, unions and optional fields.

type AutomationRow = typeof automations.$inferSelect;
type AutomationRunRow = typeof automationRuns.$inferSelect;
type ThreadRow = typeof threads.$inferSelect;

function automationIssuesOf(row: AutomationRow): Automation['issues'] {
  return storedIssues(row.issuesConfig).unwrapOr(null) ?? undefined;
}

function toAutomation(row: AutomationRow): Automation {
  return {
    id: row.id,
    projectId: row.projectId,
    userId: row.userId,
    name: row.name,
    prompt: row.prompt,
    schedule: row.schedule,
    // SAFETY: provider is DEFAULT_PROVIDER or a string updateAutomationBody accepted,
    // passed through unchecked as before (likewise model / mode / permission_mode below).
    provider: row.provider as AgentProvider,
    // SAFETY: model is DEFAULT_MODEL or a string the automation bodies accepted.
    model: row.model as AgentModel,
    // SAFETY: effort is null or a string the automation bodies accepted.
    effort: (row.effort as EffortLevel | null) ?? undefined,
    // SAFETY: mode is DEFAULT_THREAD_MODE or a string updateAutomationBody accepted.
    mode: row.mode as ThreadMode,
    // SAFETY: permission_mode is DEFAULT_PERMISSION_MODE or a string the automation bodies accepted.
    permissionMode: row.permissionMode as PermissionMode,
    baseBranch: row.baseBranch ?? undefined,
    check: storedCheck(row.checkConfig).unwrapOr(null) ?? undefined,
    issues: automationIssuesOf(row),
    runsIn: automationPlace.catch(DEFAULT_AUTOMATION_PLACE).parse(row.runsIn),
    enabled: row.enabled === 1,
    maxRunHistory: row.maxRunHistory,
    lastRunAt: row.lastRunAt ?? undefined,
    nextRunAt: row.nextRunAt ?? undefined,
    // SAFETY: automations.source is its column default 'ui', or 'repo' as services/repo-automations writes.
    source: row.source as AutomationSource,
    pendingPullRequest: row.pendingPullRequest ?? undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The issues of a run's findings, each once, and the ones its agent dismissed. */
function decisionsOf(
  findings: readonly DecidedFinding[],
): Pick<AutomationRun, 'issues' | 'dismissed'> {
  const issues = new Map<number, AutomationRunIssue>();
  const dismissed: NonNullable<AutomationRun['dismissed']> = [];
  for (const { key, content, issueNumber, issueUrl, dismissedReason } of findings) {
    const id = findingId(key);
    if (dismissedReason !== null) dismissed.push({ id, finding: content, reason: dismissedReason });
    if (issueNumber === null || issueUrl === null) continue;
    const issue = issues.get(issueNumber) ?? {
      number: issueNumber,
      url: issueUrl,
      findings: 0,
      findingIds: [],
    };
    issue.findings += 1;
    issue.findingIds.push(id);
    issues.set(issueNumber, issue);
  }
  return {
    ...(issues.size > 0 && { issues: [...issues.values()] }),
    ...(dismissed.length > 0 && { dismissed }),
  };
}

/** Where each issue is in `userId`'s factory of its project, by `<projectId>#<number>`. */
async function factoryRunsOf(
  userId: string,
  issues: ReadonlyArray<{ projectId: string; number: number }>,
): Promise<Map<string, AutomationIssueFactoryRun>> {
  const latest = await createFactoryRunsRepository().latestOfIssues(
    userId,
    [...new Set(issues.map(({ projectId }) => projectId))],
    [...new Set(issues.map(({ number }) => number))],
  );
  // Without the answer every issue would read as not in the factory.
  if (latest.isErr()) throw new Error(latest.error.message);
  return new Map(
    latest.value.map((run) => [
      `${run.projectId}#${run.issueNumber}`,
      {
        state: run.state,
        reason: decodeFactoryRunReason(run.failureReason),
        delivery: isFactoryRunInDelivery(run),
      },
    ]),
  );
}

/** What a failed run's owner can be offered besides running it again. */
async function recoveryOf(
  rows: readonly AutomationRunRow[],
): Promise<(run: AutomationRunRow) => Pick<AutomationRun, 'canRetryIssues' | 'solvedBy'>> {
  const failed = rows.filter(({ status }) => status === 'failed');
  const undecided = await runsWithUndecidedFindings(
    failed.flatMap(({ id, failureCause }) => (failureCause === 'issues' ? [id] : [])),
  );
  const completed = new Map(
    (await latestCompletedRuns([...new Set(failed.map((run) => run.automationId))])).map((run) => [
      run.automationId,
      run,
    ]),
  );
  return (run) => {
    if (run.status !== 'failed') return {};
    const later = completed.get(run.automationId);
    return {
      ...(run.threadId !== null && undecided.has(run.id) && { canRetryIssues: true }),
      ...(later &&
        later.startedAt > run.startedAt && {
          solvedBy: { runId: later.id, completedAt: later.completedAt ?? later.startedAt },
        }),
    };
  };
}

/** `userId`'s runs, each with its automation's project and what was decided about its findings. */
async function toAutomationRuns(
  userId: string,
  rows: ReadonlyArray<{ run: AutomationRunRow; projectId: string }>,
): Promise<AutomationRun[]> {
  const byRun = new Map<string | null, DecidedFinding[]>();
  for (const finding of await decidedFindings(rows.map(({ run }) => run.id))) {
    byRun.set(finding.runId, [...(byRun.get(finding.runId) ?? []), finding]);
  }
  const recovery = await recoveryOf(rows.map(({ run }) => run));
  const decided = rows.map(({ run, projectId }) => ({
    run: { ...toAutomationRun(run), ...recovery(run) },
    projectId,
    decisions: decisionsOf(byRun.get(run.id) ?? []),
  }));
  const factory = await factoryRunsOf(
    userId,
    decided.flatMap(({ projectId, decisions }) =>
      (decisions.issues ?? []).map(({ number }) => ({ projectId, number })),
    ),
  );
  return decided.map(({ run, projectId, decisions: { issues, ...decisions } }) => ({
    ...run,
    ...decisions,
    ...(issues && {
      issues: issues.map((issue) => ({
        ...issue,
        factory: factory.get(`${projectId}#${issue.number}`) ?? null,
      })),
    }),
  }));
}

function toAutomationRun(row: AutomationRunRow): AutomationRun {
  return {
    id: row.id,
    automationId: row.automationId,
    threadId: row.threadId ?? undefined,
    // SAFETY: automation_runs.status is written only by automation-repository.ts,
    // with a state of automation-run-machine. Opening its issues is part of running.
    status: row.status === 'opening' ? 'running' : (row.status as AutomationRun['status']),
    // SAFETY: triage_status is 'pending' on insert, then only a runTriageStatus value.
    triageStatus: row.triageStatus as AutomationRun['triageStatus'],
    hasFindings: row.hasFindings === null ? undefined : row.hasFindings === 1,
    summary: row.summary ?? undefined,
    failure: AUTOMATION_RUN_FAILURES.find((cause) => cause === row.failureCause),
    startedAt: row.startedAt,
    completedAt: row.completedAt ?? undefined,
  };
}

function toInboxAutomation(row: AutomationRow): InboxAutomation {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    issues: automationIssuesOf(row),
  };
}

function toInboxThread(row: ThreadRow): InboxThread {
  return {
    id: row.id,
    projectId: row.projectId ?? '',
    title: row.title,
    // SAFETY: threads.status only holds ThreadStatus values.
    status: row.status as InboxThread['status'],
    isScratch: row.isScratch === 1,
    completedAt: row.completedAt ?? undefined,
  };
}

interface RunWithOwner {
  run: AutomationRunRow;
  automation: AutomationRow;
  thread: ThreadRow | null;
}

/** Runs as the inbox shows them. */
async function toInboxItems(userId: string, rows: readonly RunWithOwner[]): Promise<InboxItem[]> {
  const runs = await toAutomationRuns(
    userId,
    rows.map(({ run, automation }) => ({ run, projectId: automation.projectId })),
  );
  return rows.map(({ automation, thread }, index) => ({
    run: runs[index]!,
    automation: toInboxAutomation(automation),
    thread: thread ? toInboxThread(thread) : undefined,
  }));
}

/**
 * A run of one of `userId`'s automations. Its thread is left out when it is a
 * previous owner's, and while its check runs, since it may go with it.
 */
async function findOwnedRun(runId: string, userId: string): Promise<RunWithOwner | undefined> {
  const [found] = await db
    .select({ run: automationRuns, automation: automations, thread: threads })
    .from(automationRuns)
    .innerJoin(automations, eq(automationRuns.automationId, automations.id))
    .leftJoin(threads, eq(automationRuns.threadId, threads.id))
    .where(and(eq(automationRuns.id, runId), eq(automations.userId, userId)));
  if (!found) return undefined;
  if (found.thread?.userId === userId && found.run.status !== 'checking') return found;
  return { ...found, run: { ...found.run, threadId: null }, thread: null };
}

async function readAutomation(id: string): Promise<Automation> {
  const rows = await db.select().from(automations).where(eq(automations.id, id));
  return toAutomation(rows[0]);
}

async function findOwnedAutomation(id: string, userId: string) {
  const rows = await db
    .select()
    .from(automations)
    .where(and(eq(automations.id, id), eq(automations.userId, userId)));
  return rows[0];
}

/**
 * Moving an automation to another project re-runs the same gate as create:
 * the run acts on that project with the owner's identity.
 */
async function requireMoveToProject(
  userId: string,
  currentProjectId: string | null,
  nextProjectId: string | undefined,
): Promise<Result<void, ApiFailure>> {
  if (nextProjectId === undefined || nextProjectId === currentProjectId) return ok(undefined);
  return requireSteerableProject(userId, nextProjectId);
}

function buildAutomationUpdates({
  enabled,
  check,
  issues,
  ...fields
}: UpdateAutomationRequest): AutomationRowUpdate {
  const updates: AutomationRowUpdate = definedFields(fields);
  if (check !== undefined) updates.checkConfig = check && JSON.stringify(check);
  if (issues !== undefined) updates.issuesConfig = issues && JSON.stringify(issues);
  if (enabled !== undefined) updates.enabled = enabled ? 1 : 0;
  return updates;
}

const notFound = () => err(failure(404, 'Not found'));

/** Issues are opened for the findings of a check. */
function issuesWithoutCheck(hasIssues: boolean, hasCheck: boolean) {
  if (!hasIssues || hasCheck) return null;
  return 'Only an automation with a check opens issues: add a check, or turn the issues off.';
}

/** Why these fields are refused on save. `friendlyMessage` is what the client's save toast shows. */
function fieldsRefusal(fields: {
  schedule?: string;
  provider?: string;
  model?: string;
  check: boolean;
  issues: boolean;
}): ApiFailure | null {
  const { schedule, provider, model, check, issues } = fields;
  const message =
    (schedule === undefined ? null : scheduleRefusal(schedule)) ??
    (provider ? providerRefusal(provider, check) : null) ??
    modelRefusal(model) ??
    issuesWithoutCheck(issues, check);
  return message === null ? null : failure(400, message, message);
}

/** What the automation would be after `data`, refused when its runs could not start. */
function updateRefusal(existing: AutomationRow, data: UpdateAutomationRequest) {
  const check = (data.check === undefined ? existing.checkConfig : data.check) !== null;
  const issues = (data.issues === undefined ? existing.issuesConfig : data.issues) !== null;
  // A provider that was accepted before is asked about only when a check needs it.
  const provider = data.provider ?? (check ? existing.provider : undefined);
  return fieldsRefusal({
    schedule: data.schedule,
    provider,
    model: data.model,
    check,
    issues,
  });
}

const placeFailure = async (automation: PlacedAutomation): Promise<ApiFailure | null> => {
  const message = await sandboxRefusal(automation);
  return message === null ? null : failure(400, message, message);
};

/** Asked only when the update names what its place depends on, so any other change can be saved. */
async function updatedPlaceFailure(existing: AutomationRow, data: UpdateAutomationRequest) {
  const { runsIn, provider, projectId } = data;
  if ((runsIn ?? provider ?? projectId) === undefined) return null;
  return placeFailure({
    userId: existing.userId,
    projectId: projectId ?? existing.projectId,
    provider: provider ?? existing.provider,
    runsIn: runsIn ?? existing.runsIn,
  });
}

/** The one change an automation of the repository takes here (openspec repo-automations, D10). */
const onlyTurnsOff = ({ enabled, ...fields }: UpdateAutomationRequest) =>
  enabled === false && Object.values(fields).every((value) => value === undefined);

const definedInRepository = () => {
  const message =
    'The repository defines this automation: change its file, or turn it on or off in Automations';
  return err(failure(409, message, message));
};

async function isStillDefined(repoAutomationId: string | null): Promise<boolean> {
  const row = repoAutomationId ? await getDefinition(repoAutomationId) : undefined;
  return row !== undefined && row.removedAt === null;
}

const noScheduler = () => err(failure(502, 'Scheduler not started'));

/** How many findings a tried check shows. */
const TRIAL_FINDINGS = 50;

export const automationsPort: AutomationsPort = {
  async repository(userId, { projectId }) {
    const visible = await requireVisibleProject(userId, projectId);
    if (visible.isErr()) return err(visible.error);
    return ok(await repoAutomationsOf(userId, projectId));
  },

  async checkRepository(userId, { projectId }) {
    const allowed = await requireSteerableProject(userId, projectId);
    if (allowed.isErr()) return err(allowed.error);
    await syncNow(projectId, userId);
    return ok(await repoAutomationsOf(userId, projectId));
  },

  async turnOn(userId, input) {
    const turned = await turnOnRepoAutomation(userId, input);
    return turned.isErr() ? err(turned.error) : ok(await readAutomation(turned.value));
  },

  async turnOff(userId, id) {
    const turned = await turnOffRepoAutomation(userId, id);
    return turned.map(() => ({ ok: true as const }));
  },

  async saveToRepository(userId, { id, definitionId }) {
    const automation = await findOwnedAutomation(id, userId);
    if (!automation) return notFound();
    const allowed = await requireSteerableProject(userId, automation.projectId);
    if (allowed.isErr()) return err(allowed.error);
    const saved = await saveToRepository(automation, definitionId);
    return saved.map((url) => ({ url }));
  },

  async inbox(userId, query) {
    const conditions: (SQL | undefined)[] = [
      // Running runs show too, with their state, until they finish.
      // One whose check runs, or found nothing new, has nothing to review.
      inArray(automationRuns.status, ['running', 'opening', 'completed', 'failed']),
      or(ne(automationRuns.status, 'completed'), isNotNull(automationRuns.threadId)),
      eq(automations.userId, userId),
      // The runs of whoever had an automation of the repository before stay theirs to read.
      or(isNull(automationRuns.threadId), eq(threads.userId, userId)),
    ];
    if (query.triageStatus) {
      conditions.push(eq(automationRuns.triageStatus, query.triageStatus));
    }
    if (query.projectId) {
      conditions.push(eq(automations.projectId, query.projectId));
    }

    const items = await db
      .select({ run: automationRuns, automation: automations, thread: threads })
      .from(automationRuns)
      .innerJoin(automations, eq(automationRuns.automationId, automations.id))
      .leftJoin(threads, eq(automationRuns.threadId, threads.id))
      .where(and(...conditions))
      .orderBy(desc(sql`coalesce(${automationRuns.completedAt}, ${automationRuns.startedAt})`));

    return ok(await toInboxItems(userId, items));
  },

  async list(userId, query) {
    const filters: ReturnType<typeof eq>[] = [eq(automations.userId, userId)];
    if (query.projectId) {
      filters.push(eq(automations.projectId, query.projectId));
    }
    const result = await db
      .select()
      .from(automations)
      .where(and(...filters))
      .orderBy(desc(automations.createdAt));
    return ok(result.map(toAutomation));
  },

  async get(userId, id) {
    const automation = await findOwnedAutomation(id, userId);
    return automation ? ok(toAutomation(automation)) : notFound();
  },

  async create(userId, data) {
    const allowed = await requireSteerableProject(userId, data.projectId);
    if (allowed.isErr()) return err(allowed.error);
    const provider = data.provider || DEFAULT_PROVIDER;
    const { schedule, check, issues, runsIn } = data;
    const refused =
      fieldsRefusal({ schedule, provider, model: data.model, check: !!check, issues: !!issues }) ??
      (await placeFailure({ userId, projectId: data.projectId, provider, runsIn }));
    if (refused) return err(refused);

    const id = nanoid();
    const now = new Date().toISOString();
    await db.insert(automations).values({
      id,
      projectId: data.projectId,
      userId,
      name: data.name,
      prompt: data.prompt,
      schedule: data.schedule,
      provider,
      model: data.model || DEFAULT_MODEL,
      effort: data.effort ?? null,
      mode: DEFAULT_THREAD_MODE,
      permissionMode: data.permissionMode || DEFAULT_PERMISSION_MODE,
      baseBranch: null,
      checkConfig: data.check ? JSON.stringify(data.check) : null,
      issuesConfig: data.issues ? JSON.stringify(data.issues) : null,
      runsIn: runsIn ?? DEFAULT_AUTOMATION_PLACE,
      enabled: 1,
      maxRunHistory: 20,
      createdAt: now,
      updatedAt: now,
    });

    await rescheduleAutomation(id);
    return ok(await readAutomation(id));
  },

  async update(userId, id, data) {
    const existing = await findOwnedAutomation(id, userId);
    if (!existing) return notFound();
    if (existing.source === 'repo' && !onlyTurnsOff(data)) return definedInRepository();

    const movable = await requireMoveToProject(userId, existing.projectId, data.projectId);
    if (movable.isErr()) return err(movable.error);
    const refused = updateRefusal(existing, data) ?? (await updatedPlaceFailure(existing, data));
    if (refused) return err(refused);

    const updates = buildAutomationUpdates(data);
    if (data.projectId !== undefined && data.projectId !== existing.projectId) {
      // Another repository: nothing it found or opened in the old one applies.
      updates.permanentIssue = null;
      updates.permanentIssueAskedAt = null;
      updates.pendingDefinitionId = null;
      updates.pendingPullRequest = null;
      await forgetFindings(id);
    }
    if (Object.keys(updates).length > 0) {
      updates.updatedAt = new Date().toISOString();
      await db.update(automations).set(updates).where(eq(automations.id, id));
      await rescheduleAutomation(id);
    }
    return ok(await readAutomation(id));
  },

  async remove(userId, id) {
    const existing = await findOwnedAutomation(id, userId);
    if (!existing) return notFound();
    if (existing.source === 'repo' && (await isStillDefined(existing.repoAutomationId))) {
      return definedInRepository();
    }
    unscheduleAutomation(id);
    await db.delete(automations).where(eq(automations.id, id));
    return ok({ ok: true as const });
  },

  async trigger(userId, id) {
    const automation = await findOwnedAutomation(id, userId);
    if (!automation) return notFound();
    const result = await runAutomation(automation);
    if (result.isErr()) return err(failure(result.error.status, result.error.message));
    const { runId, threadId } = result.value;
    return ok({ ok: true as const, runId, threadId });
  },

  async tryCheck(userId, { projectId, check }) {
    const allowed = await requireSteerableProject(userId, projectId);
    if (allowed.isErr()) return err(allowed.error);
    const ports = automationRunnerPorts();
    if (!ports) return noScheduler();
    const started = await startCheck(ports, { userId, projectId }, automationCheck.parse(check));
    return started
      .map((jobId) => ({ jobId }))
      .mapErr(({ message }) => failure(502, message, `The check could not start: ${message}`));
  },

  async checkTrial(userId, { projectId, jobId }) {
    const ports = automationRunnerPorts();
    if (!ports) return noScheduler();
    const read = await readCheck(ports, { userId, projectId }, jobId);
    if (read.isErr()) {
      const { unreachable, message } = read.error;
      return ok(unreachable ? { state: 'running' } : { state: 'failed', reason: message });
    }
    if (read.value.state === 'running') return ok({ state: 'running' });
    const { result } = read.value;
    if (!result.ok) return ok({ state: 'failed', reason: result.reason });
    const found = findingsOf(result.lines).map((finding) => finding.content);
    return ok({ state: 'done', count: found.length, findings: found.slice(0, TRIAL_FINDINGS) });
  },

  async runs(userId, id) {
    const automation = await findOwnedAutomation(id, userId);
    if (!automation) return notFound();
    const rows = await db
      .select({ run: automationRuns, threadOwner: threads.userId })
      .from(automationRuns)
      .leftJoin(threads, eq(automationRuns.threadId, threads.id))
      .where(eq(automationRuns.automationId, id))
      .orderBy(desc(automationRuns.startedAt));
    // A run of a previous owner is history here, without its thread.
    const runs = rows.map(({ run, threadOwner }) => ({
      run: threadOwner === userId ? run : { ...run, threadId: null },
      projectId: automation.projectId,
    }));
    return ok(await toAutomationRuns(userId, runs));
  },

  async run(userId, runId) {
    const found = await findOwnedRun(runId, userId);
    if (!found) return notFound();
    const [item] = await toInboxItems(userId, [found]);
    return ok(item!);
  },

  async runAgain(userId, runId) {
    const found = await findOwnedRun(runId, userId);
    if (!found) return notFound();
    const started = await runAgain(found.automation, found.run);
    return started.mapErr(({ status, message }) => failure(status, message, message));
  },

  async retryIssues(userId, runId) {
    const found = await findOwnedRun(runId, userId);
    if (!found) return notFound();
    const { threadId } = found.run;
    // Its answer is in its thread, which must be the caller's.
    if (threadId === null) return notFound();
    const retried = await retryIssues(found.automation, { ...found.run, threadId });
    return retried
      .map(() => ({ ok: true as const }))
      .mapErr(({ status, message }) => failure(status, message, message));
  },

  async triageRun(userId, runId, triageStatus) {
    const owner = await db
      .select({ id: automationRuns.id })
      .from(automationRuns)
      .innerJoin(automations, eq(automationRuns.automationId, automations.id))
      .where(and(eq(automationRuns.id, runId), eq(automations.userId, userId)));
    if (!owner[0]) return notFound();

    await db.update(automationRuns).set({ triageStatus }).where(eq(automationRuns.id, runId));
    return ok({ ok: true as const });
  },
};
