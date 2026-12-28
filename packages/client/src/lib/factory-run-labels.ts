/**
 * How a factory run reads in the UI (change issue-factory, factory-manual-queue):
 * the state's label and badge variant, and why a queued issue waits. Shared by
 * the project's factory runs list and the Issues tab.
 */
import { ciBlockedCausesListed, type CiBlockedCause } from '@funny/shared/ci-blocked-cause';
import {
  encodeFactoryRunReason,
  FACTORY_RUN_IN_FLIGHT_STATES,
  FACTORY_RUN_STATE_LIST,
  factoryRunRunsNothing,
  isFactoryRunInFlight,
  isFactoryRunSettled,
  reviewAllowsMerge,
  type FactoryReviewFinding,
  type FactoryRunReason,
} from '@funny/shared/contracts/factory';
import { threadDisplayTitle } from '@funny/shared/thread-title';
import type { TFunction } from 'i18next';

import type { FactoryRun, FactoryWaitReason } from '@/lib/api/factory';

/**
 * States in which nothing runs and nothing will by itself: ended, or on hold
 * (it waits for a person to release it). From the contract's state table.
 */
export const ENDED_FACTORY_STATES: ReadonlySet<FactoryRun['state']> = new Set(
  FACTORY_RUN_STATE_LIST.filter(factoryRunRunsNothing),
);

/**
 * How a run is named where an issue run shows `#<n>` (change flow-triggers):
 * its issue, else the name of the schedule that started it, else "Run now".
 */
export function factoryRunRef(
  t: TFunction,
  run: Pick<FactoryRun, 'issueNumber' | 'triggerName'>,
): string {
  if (run.issueNumber !== null) return `#${run.issueNumber}`;
  return run.triggerName ?? t('factory.runNow', 'Run now');
}

/** A run's title while it has no thread to take one from: its issue's title when the run read it. */
export function factoryRunFallbackTitle(
  t: TFunction,
  run: Pick<FactoryRun, 'issueNumber' | 'issueTitle' | 'triggerName' | 'flowName'>,
): string {
  if (run.issueNumber !== null && run.issueTitle) {
    return t('factoryView.issueTitleNamed', '#{{number}} {{title}}', {
      number: run.issueNumber,
      title: run.issueTitle,
      interpolation: { escapeValue: false },
    });
  }
  if (run.issueNumber !== null) {
    return t('factoryView.issueTitle', 'Issue #{{number}}', { number: run.issueNumber });
  }
  const ref = factoryRunRef(t, run);
  return run.flowName ? `${ref} · ${run.flowName}` : ref;
}

/**
 * A run's title: its issue's (the ticket's) when the run read it, else its
 * thread's, else the fallback. Not the thread's title first: that one carries
 * the factory's `[Factory] #N` prefix and keeps the issue title it was created with.
 */
export function factoryRunTitle(
  t: TFunction,
  run: Pick<FactoryRun, 'issueNumber' | 'issueTitle' | 'triggerName' | 'flowName'>,
  threadTitle: string | undefined,
): string {
  if (run.issueNumber !== null && run.issueTitle) return factoryRunFallbackTitle(t, run);
  return threadDisplayTitle(threadTitle, factoryRunFallbackTitle(t, run));
}

/**
 * A run's title on a board card, where the issue number sits in the card's
 * footer: the issue's title without the `#N` prefix when known, else the
 * thread's title, else the fallback (`Issue #N` or the schedule name).
 */
export function factoryRunCardTitle(
  t: TFunction,
  run: Pick<FactoryRun, 'issueNumber' | 'issueTitle' | 'triggerName' | 'flowName'>,
  threadTitle?: string,
): string {
  if (run.issueTitle) return run.issueTitle;
  return threadDisplayTitle(threadTitle, factoryRunFallbackTitle(t, run));
}

/** "Factory · #225", or "Factory · Nightly audit" for a run without an issue. */
export function factoryRunBanner(
  t: TFunction,
  run: Pick<FactoryRun, 'issueNumber' | 'triggerName'>,
): string {
  return t('factory.banner.subject', 'Factory · {{subject}}', { subject: factoryRunRef(t, run) });
}

export function factoryRunStateLabel(t: TFunction, state: FactoryRun['state']): string {
  const labels: Record<FactoryRun['state'], string> = {
    requested: t('factory.state.requested', 'In queue'),
    queued: t('factory.state.queued', 'Queued'),
    triaging: t('factory.state.triaging', 'Triaging'),
    needs_info: t('factory.state.needsInfo', 'Needs info'),
    needs_spec: t('factory.state.needsSpec', 'Needs a spec'),
    preparing: t('factory.state.preparing', 'Preparing'),
    working: t('factory.state.working', 'Working'),
    pr_open: t('factory.state.prOpen', 'PR open'),
    waiting_ci: t('factory.state.waitingCi', 'Waiting for CI'),
    // A follow-up after the pull request opened: CI, a conflict, the review or a comment.
    fixing: t('factory.state.fixing', 'Agent fixing'),
    reviewing: t('factory.state.reviewing', 'In review'),
    merging: t('factory.state.merging', 'In the merge lane'),
    waiting_human: t('factory.state.waitingHuman', 'Waiting for you'),
    merged: t('factory.state.merged', 'Merged'),
    no_change: t('factory.state.noChange', 'No change needed'),
    done: t('factory.state.done', 'Done'),
    failed: t('factory.state.failed', 'Failed'),
    stopped: t('factory.state.stopped', 'Stopped'),
    on_hold: t('factory.state.onHold', 'On hold'),
  };
  return labels[state];
}

export function factoryRunStateVariant(state: FactoryRun['state']) {
  if (state === 'waiting_human') return 'default' as const;
  if (state === 'failed') return 'destructive' as const;
  return ENDED_FACTORY_STATES.has(state) ? ('outline' as const) : ('secondary' as const);
}

const issues = (numbers: number[]) => numbers.map((n) => `#${n}`).join(', ');

/**
 * The factory's two words for a run held by other issues, the same on every
 * surface (card label, its tooltip, the detail panel, the dependency chip):
 * `waiting` moves on by itself once the other issue gets on ("Waiting for #X"),
 * `blocked` does not move until a person acts ("Blocked by #X"). Null for a
 * wait that names no issue (a free slot, the proof rules, a red base).
 */
export type FactoryWaitVerb = 'waiting' | 'blocked';

const BLOCKED_BY_ISSUES: ReadonlySet<FactoryWaitReason['kind']> = new Set([
  'blocker-not-sent',
  'blocker-failed',
  'circular',
]);

const WAITING_FOR_ISSUES: ReadonlySet<FactoryWaitReason['kind']> = new Set([
  'blocker-in-progress',
  'blocker-waiting-merge',
  'blocker-other-repo',
  'blocker-on-other-branch',
  'paths-overlap',
  'paths-awaiting-approval',
]);

export function factoryWaitVerb(kind: FactoryWaitReason['kind']): FactoryWaitVerb | null {
  if (BLOCKED_BY_ISSUES.has(kind)) return 'blocked';
  return WAITING_FOR_ISSUES.has(kind) ? 'waiting' : null;
}

/** What follows the issues in a short label ("Waiting for #604 · same files"); null when nothing. */
export function factoryWaitCause(t: TFunction, kind: FactoryWaitReason['kind']): string | null {
  switch (kind) {
    case 'blocker-waiting-merge':
      return t('factory.waitCause.pullRequest', 'its pull request');
    case 'blocker-other-repo':
      return t('factory.waitCause.otherRepo', 'another repository');
    case 'blocker-on-other-branch':
      return t('factory.waitCause.otherBranch', 'to reach this branch');
    case 'paths-overlap':
      return t('factory.waitCause.sameFiles', 'same files');
    case 'paths-awaiting-approval':
      return t('factory.waitCause.sameFilesApproval', 'same files, awaiting approval');
    case 'blocker-not-sent':
      return t('factory.waitCause.notSent', 'not in the factory');
    case 'blocker-failed':
      return t('factory.waitCause.failed', 'its run failed');
    case 'circular':
      return t('factory.waitCause.circular', 'circular');
    default:
      return null;
  }
}

/**
 * The short form of a wait on other issues: the verb, the issues and the
 * cause ("Waiting for #604 · same files"). Null for a wait that names no issue.
 */
export function factoryWaitShortLabel(
  t: TFunction,
  reason: Pick<FactoryWaitReason, 'kind' | 'blockers'>,
): string | null {
  const verb = factoryWaitVerb(reason.kind);
  if (!verb || reason.blockers.length === 0) return null;
  const [first] = reason.blockers;
  const more = reason.blockers.length - 1;
  const list = more > 0 ? `#${first} +${more}` : `#${first}`;
  const head =
    verb === 'blocked'
      ? t('factory.waitShort.blockedBy', 'Blocked by {{issues}}', { issues: list })
      : t('factory.waitShort.waitingFor', 'Waiting for {{issues}}', { issues: list });
  const cause = factoryWaitCause(t, reason.kind);
  return cause ? `${head} · ${cause}` : head;
}

/**
 * The member's provider account usage limit pauses the factory (openspec
 * factory-account-limit-pause): until its reset, in local time, when known.
 */
export function accountLimitText(t: TFunction, resetsAt: string | null | undefined): string {
  const at = resetsAt ? new Date(resetsAt) : null;
  if (!at || Number.isNaN(at.getTime())) {
    return t('factory.wait.accountLimitUnknown', 'Account usage limit, reset time unknown');
  }
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return t('factory.wait.accountLimit', 'Account usage limit until {{time}}', { time });
}

/**
 * The member's 5-hour account usage is at the factory's threshold (issue #799):
 * until its reset, in local time, when known. Not the limit itself: nothing was cut.
 */
export function accountUsageText(t: TFunction, resetsAt: string | null | undefined): string {
  const at = resetsAt ? new Date(resetsAt) : null;
  if (!at || Number.isNaN(at.getTime())) {
    return t(
      'factory.wait.accountUsageUnknown',
      "the account's 5-hour usage is at the factory's threshold, reset time unknown",
    );
  }
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return t(
    'factory.wait.accountUsage',
    "the account's 5-hour usage is at the factory's threshold until {{time}}",
    { time },
  );
}

/** The short name of a GitHub limit that kept CI from running, for a problem's title or a wait. */
export function ciBlockedCauseLabel(t: TFunction, cause: CiBlockedCause): string {
  switch (cause) {
    case 'actions-budget':
      return t('factoryBoard.problem.ciCause.actionsBudget', 'Actions budget');
    case 'artifact-quota':
      return t('factoryBoard.problem.ciCause.artifactQuota', 'Artifact storage full');
    default:
      return t('factoryBoard.problem.ciCause.billing', 'GitHub billing');
  }
}

/** Why a queued issue waits for a limit that holds the whole queue. */
function limitWaitText(
  t: TFunction,
  kind: 'account-limit' | 'account-usage' | 'ci-limit',
  detail: string,
): string {
  switch (kind) {
    case 'account-limit':
      return accountLimitText(t, detail);
    case 'account-usage':
      return t('factory.wait.usageHold', 'Held: {{usage}}', {
        usage: accountUsageText(t, detail),
      });
    case 'ci-limit':
      return t(
        'factory.wait.ciLimit',
        'GitHub is not running this repository’s CI ({{limits}}). The factory’s notice says what to change',
        {
          limits: ciBlockedCausesListed(detail)
            .map((cause) => ciBlockedCauseLabel(t, cause))
            .join(', '),
        },
      );
  }
}

/** Why a queued issue is not admitted yet. */
export function factoryWaitReasonText(t: TFunction, reason: FactoryWaitReason): string {
  const blockers = issues(reason.blockers);
  const detail = reason.detail ?? '';
  switch (reason.kind) {
    case 'blocker-not-sent':
      return t('factory.wait.notSent', 'Blocked by {{blockers}}, which is not in the factory', {
        blockers,
      });
    case 'blocker-in-progress':
      return t('factory.wait.inProgress', 'Waiting for {{blockers}} to finish', { blockers });
    case 'blocker-waiting-merge':
      return t(
        'factory.wait.waitingMerge',
        'Waiting for {{blockers}}: its pull request has to merge first',
        { blockers },
      );
    case 'blocker-failed':
      return t('factory.wait.failed', 'Blocked by {{blockers}}, whose run failed or was stopped', {
        blockers,
      });
    case 'blocker-other-repo':
      return t('factory.wait.otherRepo', 'Waiting for {{blockers}} in another repository', {
        blockers,
      });
    case 'circular':
      return t('factory.wait.circular', 'Blocked by a circular dependency with {{blockers}}', {
        blockers,
      });
    case 'blockers-unreadable':
      return t('factory.wait.unreadable', 'Its blockers could not be read from GitHub');
    case 'paths-overlap':
      return t(
        'factory.wait.pathsOverlap',
        'Waiting for {{blockers}}: it works on the same files',
        { blockers },
      );
    case 'paths-awaiting-approval':
      return t(
        'factory.wait.pathsAwaitingApproval',
        'Waiting for {{blockers}}: it holds the same files while it waits for an approval',
        { blockers },
      );
    case 'no-free-slot':
      return t(
        'factory.wait.noFreeSlot',
        'Waiting for a free slot: the factory is running as many runs as it may',
      );
    case 'lane-ambiguous':
      return t(
        'factory.wait.laneAmbiguous',
        'It carries the labels of several features ({{lanes}}): leave one',
        { lanes: detail },
      );
    case 'lane-invalid':
      return t('factory.wait.laneInvalid', 'Its feature label cannot be used: {{why}}', {
        why: detail,
      });
    case 'blocker-on-other-branch':
      return t(
        'factory.wait.otherBranch',
        'Waiting for {{blockers}}, merged into another branch, to reach this one',
        { blockers },
      );
    case 'base-incident':
      return t(
        'factory.wait.baseIncident',
        'Waiting for {{branch}}: its checks turned red after a factory merge',
        { branch: detail },
      );
    case 'base-missing':
      return t('factory.wait.baseMissing', 'base branch `{{branch}}` no longer exists on GitHub', {
        branch: detail,
      });
    case 'proof-not-configured':
      return t(
        'factory.wait.proofNotConfigured',
        'Regression proof not configured: its flow has no proof rules, so it would never merge',
      );
    default:
      return limitWaitText(t, reason.kind, detail);
  }
}

export type FactoryStepStatus = 'done' | 'current' | 'failed' | 'pending';

/** States a flow is moving through a step in. */
const MOVING: ReadonlySet<FactoryRun['state']> = new Set(FACTORY_RUN_IN_FLIGHT_STATES);

/** The agent found nothing to change: the run ended, explained on the issue. Not a failure. */
export function isFactoryRunNoChange(run: Pick<FactoryRun, 'state'>): boolean {
  return run.state === 'no_change';
}

/** No commit and no pull request, but unsaved work in the run's checkout: a person looks. */
export function isFactoryRunUnsavedWork(run: Pick<FactoryRun, 'state' | 'reason'>): boolean {
  return run.state === 'waiting_human' && run.reason?.kind === 'no-change';
}

/** Commits in the run's checkout that the agent never pushed, so no pull request: a person looks. */
export function isFactoryRunNotPushed(run: Pick<FactoryRun, 'state' | 'reason'>): boolean {
  return run.state === 'waiting_human' && run.reason?.kind === 'not-pushed';
}

/**
 * Whether the run's pipeline stopped on an error: it failed, or it waits for
 * the member after a failure (the flow's `on_failure` parked it).
 */
export function isFactoryRunFailed(run: Pick<FactoryRun, 'state' | 'reason'>): boolean {
  return run.state === 'failed' || (run.state === 'waiting_human' && run.reason !== null);
}

/**
 * Held at the merge because its change is high risk and the factory merges
 * only low-risk changes by itself: the server offers the member to approve it.
 */
export function isFactoryRunAwaitingMergeApproval(run: Pick<FactoryRun, 'controls'>): boolean {
  return run.controls.includes('approve-merge');
}

/**
 * Stopped by the member (or its pull request closed) while it was failed or
 * parked after a failure: the run ended, but on an error nobody fixed.
 */
export function isFactoryRunStoppedAfterFailure(
  run: Pick<FactoryRun, 'state' | 'reason'>,
): boolean {
  return run.state === 'stopped' && run.reason !== null;
}

/** The step the run failed at, when it failed at one. */
export function factoryRunFailedStep(
  run: Pick<FactoryRun, 'state' | 'currentStep' | 'flowSteps' | 'reason'>,
): string | null {
  return factoryRunSteps(run).find((step) => step.status === 'failed')?.name ?? null;
}

/**
 * Each step of the run's flow, with how far the run got: the steps before the
 * current one are done; the current one is in progress, or failed when the
 * run failed (or waits for the member after a failure) there. A run whose flow
 * ended without a current step (merged, or parked with its PR ready) has done
 * them all. Older runs recorded no steps: only the current one is known.
 */
export function factoryRunSteps(
  run: Pick<FactoryRun, 'state' | 'currentStep' | 'flowSteps' | 'reason'>,
): Array<{ name: string; status: FactoryStepStatus }> {
  const names = run.flowSteps.length > 0 ? run.flowSteps : run.currentStep ? [run.currentStep] : [];
  const at = run.currentStep ? names.indexOf(run.currentStep) : -1;
  const flowEnded = run.state === 'merged' || (run.state === 'waiting_human' && at === -1);
  const failedHere = isFactoryRunFailed(run);
  return names.map((name, index) => {
    if (flowEnded) return { name, status: 'done' };
    if (at === -1 || index > at) return { name, status: 'pending' };
    if (index < at) return { name, status: 'done' };
    if (failedHere) return { name, status: 'failed' };
    return { name, status: MOVING.has(run.state) ? 'current' : 'pending' };
  });
}

/** The name the "delivered" marker carries after a run's flow steps (openspec factory-delivery). */
export const FACTORY_DELIVERED_MARKER = 'delivered';

/**
 * The "delivered" marker that ends the flow of a run with a pull request
 * (openspec factory-delivery): done once the run merged and its lane, when it
 * has one, delivered too; current while the run or its lane is in delivery;
 * otherwise not reached. Null for a run without a pull request.
 */
export function factoryRunDeliveryStatus(
  run: Pick<FactoryRun, 'state' | 'prUrl'> & { delivery?: boolean },
  laneInDelivery = false,
): FactoryStepStatus | null {
  if (!run.prUrl) return null;
  if (run.state === 'merged') return laneInDelivery ? 'current' : 'done';
  return run.delivery ? 'current' : 'pending';
}

/** The factory view's groups (`/factory`), in the order it shows them. */
export type FactoryQueueSection = 'waiting' | 'active' | 'delivery' | 'queue' | 'failed' | 'ended';

const SECTION_OF: Record<FactoryRun['state'], FactoryQueueSection> = {
  waiting_human: 'waiting',
  // Parked on its issue: it needs an answer there, from whoever wrote the issue.
  needs_info: 'waiting',
  // Waits on the team: the spec writer's questions, or a draft to approve.
  needs_spec: 'waiting',
  queued: 'active',
  triaging: 'active',
  preparing: 'active',
  working: 'active',
  pr_open: 'active',
  waiting_ci: 'active',
  fixing: 'active',
  reviewing: 'active',
  merging: 'active',
  requested: 'queue',
  failed: 'failed',
  merged: 'ended',
  no_change: 'ended',
  done: 'ended',
  stopped: 'ended',
  // Put on hold by a person: it asks nothing of anyone until it is released.
  on_hold: 'ended',
};

const FACTORY_QUEUE_SECTIONS: readonly FactoryQueueSection[] = [
  'waiting',
  'active',
  'delivery',
  'queue',
  'failed',
  'ended',
];

/**
 * Runs per section: a run in delivery in its own section (it waits on its
 * pull request, not on a person in funny), the queue in its order, the others
 * newest first (the server's order).
 */
export function groupFactoryRuns<R extends FactoryRun>(
  runs: R[],
): Record<FactoryQueueSection, R[]> {
  const groups: Record<FactoryQueueSection, R[]> = {
    waiting: [],
    active: [],
    delivery: [],
    queue: [],
    failed: [],
    ended: [],
  };
  // The server says which parked runs wait on their pull request (openspec factory-delivery).
  // A run at an open gate is in flight but waits for a person's answer.
  for (const run of runs) {
    const section = run.delivery
      ? 'delivery'
      : isFactoryRunInFlight(run.state) && run.reason?.kind === 'gate'
        ? 'waiting'
        : SECTION_OF[run.state];
    groups[section].push(run);
  }
  groups.queue.sort((a, b) => (a.queueOrder ?? 0) - (b.queueOrder ?? 0));
  return groups;
}

/** Sentinel lane filter value matching runs that have no lane (target the factory's main branch). */
export const FACTORY_NO_LANE = '~none';

/**
 * A lane filter value (openspec factory-lanes D10). A lane is unique per
 * factory only, and the view spans projects, so the value names both:
 * `auth` of project A and `auth` of project B are two values.
 */
export function factoryLaneKey(projectId: string, lane: string | null): string {
  return lane === null ? FACTORY_NO_LANE : `${projectId}:${lane}`;
}

/** One option of the lane filter. */
export interface FactoryLaneOption {
  value: string;
  /** The lane's name, with its project's when more than one project is shown. */
  label: string;
  /** The lane's label and branch, when its row is known. */
  detail?: string;
}

/**
 * The lane filter's options (D10): the lanes of the caller's factories, with
 * or without loaded runs, plus the lanes of the loaded runs (a removed lane's
 * runs stay filterable), one per project and lane, sorted by name.
 */
export function factoryLaneOptions(
  lanes: readonly { projectId: string; name: string; label: string; branch: string }[],
  runs: readonly { projectId: string; lane: string | null }[],
  projectNameById: ReadonlyMap<string, string>,
): FactoryLaneOption[] {
  const byKey = new Map<string, { projectId: string; name: string; detail?: string }>();
  for (const lane of lanes) {
    byKey.set(factoryLaneKey(lane.projectId, lane.name), {
      projectId: lane.projectId,
      name: lane.name,
      detail: `${lane.label} → ${lane.branch}`,
    });
  }
  for (const run of runs) {
    if (run.lane === null) continue;
    const key = factoryLaneKey(run.projectId, run.lane);
    if (!byKey.has(key)) byKey.set(key, { projectId: run.projectId, name: run.lane });
  }
  const projects = new Set([...byKey.values()].map((lane) => lane.projectId));
  const named = projects.size > 1;
  return [...byKey.entries()]
    .map(([value, lane]) => ({
      value,
      label: named
        ? `${lane.name} · ${projectNameById.get(lane.projectId) ?? lane.projectId}`
        : lane.name,
      detail: lane.detail,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** What the factory view filters its runs by. */
export interface FactoryRunFilter {
  /** Matches the issue number (a leading `#` is ignored), the project name, the lane or the current step. */
  search: string;
  caseSensitive: boolean;
  /** The states to keep; empty keeps every state. */
  states: ReadonlySet<string>;
  /** The projects to keep; empty keeps every project. */
  projectIds: ReadonlySet<string>;
  /** The lanes to keep (`factoryLaneKey` values; `FACTORY_NO_LANE` matches unlaned runs); empty keeps every lane. */
  lanes?: ReadonlySet<string>;
  projectNameById: ReadonlyMap<string, string>;
  /** Hide the runs that finished without needing anyone (merged, done, no change, stopped). */
  activeOnly?: boolean;
}

/** The runs the factory view shows, in its order (waiting, in progress, queue, failed, ended). */
export function filterFactoryRuns<R extends FactoryRun & { projectId: string }>(
  runs: R[],
  {
    search,
    caseSensitive,
    states,
    projectIds,
    lanes,
    projectNameById,
    activeOnly,
  }: FactoryRunFilter,
): R[] {
  const fold = (text: string) => (caseSensitive ? text : text.toLowerCase());
  const needle = fold(search.trim().replace(/^#/, ''));
  const matchesSearch = (run: R) => {
    if (!needle) return true;
    const fields = [
      run.issueNumber === null ? '' : String(run.issueNumber),
      run.triggerName ?? '',
      projectNameById.get(run.projectId) ?? '',
      run.lane ?? '',
      run.currentStep ?? '',
    ];
    return fields.some((field) => fold(field).includes(needle));
  };
  const matchesLane = (run: R) =>
    !lanes || lanes.size === 0 || lanes.has(factoryLaneKey(run.projectId, run.lane));
  const kept = runs.filter(
    (run) =>
      !(activeOnly && isFactoryRunSettled(run.state)) &&
      (states.size === 0 || states.has(run.state)) &&
      (projectIds.size === 0 || projectIds.has(run.projectId)) &&
      matchesLane(run) &&
      matchesSearch(run),
  );
  const groups = groupFactoryRuns(kept);
  return FACTORY_QUEUE_SECTIONS.flatMap((section) => groups[section]);
}

/**
 * A run in flight whose step's thread waits for its runner to resume it: not a
 * failure, its state and step are unchanged (the server's `runner-interrupted`).
 */
export function isFactoryRunWaitingForRunner(run: Pick<FactoryRun, 'state' | 'reason'>): boolean {
  return isFactoryRunInFlight(run.state) && run.reason?.kind === 'runner-interrupted';
}

/**
 * A run in flight whose step waits in place, not a failure: for its runner, or
 * for its member's account usage limit to lift (the server's `account-limit`).
 */
export function isFactoryRunWaitingInStep(run: Pick<FactoryRun, 'state' | 'reason'>): boolean {
  return (
    isFactoryRunWaitingForRunner(run) ||
    (isFactoryRunInFlight(run.state) && run.reason?.kind === 'account-limit')
  );
}

/**
 * Why a parked or failed run stopped, in a few words. Every kind the server
 * sends is worded here: a new kind without a case does not compile. A kind
 * with no wording of its own (the server's own text, a blocked CI verdict) is
 * shown as the server wrote it.
 */
// One case per reason kind of the contract: its size is the contract's, and a
// kind without a case must not compile (`unknownReason`).
// fallow-ignore-next-line complexity
export function factoryRunReasonText(t: TFunction, reason: FactoryRunReason): string {
  switch (reason.kind) {
    case 'no-review':
      return t('factory.reason.noReview', 'Not merged: this commit has no review');
    case 'review-failed':
      return t('factory.reason.reviewFailed', 'Not merged: its review did not pass');
    case 'high-risk':
      return t('factory.reason.highRisk', 'Not merged: high risk, it needs you');
    case 'history-rewritten':
      return t('factory.reason.rewritten', 'Not merged: the branch was rewritten');
    case 'needs-info':
      return t(
        'factory.reason.needsInfo',
        'Asked on the issue: it starts again when the issue changes',
      );
    case 'proof-impossible':
      return t(
        'factory.reason.proofImpossible',
        'Only tests changed, so its regression proof cannot run',
      );
    case 'proof-runner-offline':
      return t(
        'factory.reason.proofRunnerOffline',
        'Not proved: the runner was offline. Retry when it is online',
      );
    case 'no-verdict':
      return t('factory.reason.noVerdict', 'The review gave no verdict');
    case 'not-pushed':
      return t('factory.reason.notPushed', 'Committed, but never pushed: no pull request');
    case 'pr-comments':
      return t('factory.reason.prComments', 'Not merged: its pull request has comments to act on');
    case 'runner-interrupted':
      return t('factory.reason.runnerInterrupted', 'Waiting for the runner to resume its agent');
    case 'account-limit':
      return accountLimitText(t, reason.resetsAt);
    case 'preparing':
      return t('factory.reason.preparing', 'Preparing the worktree');
    case 'preparing-queued':
      return t('factory.reason.preparingQueued', 'Preparing the worktree ({{place}} in queue)', {
        place: ordinalPlace(reason.position),
      });
    case 'preparing-ready':
      return t('factory.reason.preparingReady', 'Worktree ready, waiting for a free slot');
    case 'gate':
      return t('factory.reason.gate', 'Waiting for your answer at {{step}}', { step: reason.step });
    case 'gate-rejected':
      return t('factory.reason.gateRejected', 'Rejected at {{step}}', { step: reason.step });
    case 'gate-timed-out':
      return t('factory.reason.gateTimedOut', 'Nobody answered {{step}} in time', {
        step: reason.step,
      });
    case 'merge-rounds-spent':
    case 'stacked':
    case 'merge-queue':
    case 'base-moving':
    case 'no-change':
    case 'pr-closed':
    case 'ci-blocked':
    case 'proof-failed-on-head':
    case 'message':
      return encodeFactoryRunReason(reason);
    default:
      return unknownReason(t, reason);
  }
}

/** 1st, 2nd, 3rd, 4th… of a queue place. */
function ordinalPlace(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/**
 * A reason kind this client does not know (a newer server than its client):
 * a plain "Problem". Typed `never`, so a kind the contract adds without a case
 * above fails the typecheck.
 */
function unknownReason(t: TFunction, _reason: never): string {
  return t('factoryBoard.problem.other', 'Problem');
}

type DetailRun = Pick<FactoryRun, 'reason' | 'risk'>;

/** The server's own text for a reason, as it stored it. */
const storedText = (_t: TFunction, run: DetailRun): string =>
  run.reason ? encodeFactoryRunReason(run.reason) : '';

function highRiskDetail(t: TFunction, run: DetailRun): string {
  const reasons = run.risk?.level === 'high' ? run.risk.reasons : [];
  return reasons.length > 0
    ? t(
        'factory.reasonDetail.highRisk',
        'This factory merges only low-risk changes by itself, and this one is high risk: {{reasons}}. Review the pull request and merge it yourself, or set "Merges by itself" to "All" in the factory settings.',
        { reasons: reasons.join('; ') },
      )
    : t(
        'factory.reasonDetail.highRiskUnknown',
        'This factory merges only low-risk changes by itself, and this one is high risk. Review the pull request and merge it yourself, or set "Merges by itself" to "All" in the factory settings.',
      );
}

/**
 * The explanation of each reason kind. Every kind the contract has needs an
 * entry (`satisfies`), so a new kind without one does not compile; a kind with
 * no explanation of its own shows the server's text.
 */
const REASON_DETAIL = {
  'high-risk': highRiskDetail,
  'no-review': (t) =>
    t(
      'factory.reasonDetail.noReview',
      "The commit it would merge has no verdict from the flow's review step, so nothing checked it. Review the pull request and merge it yourself.",
    ),
  'review-failed': (t) =>
    t(
      'factory.reasonDetail.reviewFailed',
      'The review of the commit it would merge did not pass. Read its findings on the pull request, then follow up on this thread to fix them or merge it yourself.',
    ),
  'history-rewritten': (t) =>
    t(
      'factory.reasonDetail.rewritten',
      'The branch no longer contains the commit that was reviewed (a rebase or a force push), so what would be merged was not checked. Look at the new head on the pull request before merging it yourself.',
    ),
  'merge-rounds-spent': (t) =>
    t(
      'factory.reasonDetail.mergeRounds',
      "The agent's rounds of fixes did not get the change to merge with its base branch. Look at the pull request and resolve it yourself.",
    ),
  'base-moving': (t) =>
    t(
      'factory.reasonDetail.baseMoving',
      'GitHub refused the merge several times because the base branch or the pull request kept changing. Retry the run when the branch is quiet.',
    ),
  'pr-comments': (t) =>
    t(
      'factory.reasonDetail.prComments',
      'Reviewers commented on the pull request after the factory last looked at it. The factory reads the comments now: it answers questions, and sends the changes they ask for to the implementer, which pushes a new commit that is checked and reviewed again.',
    ),
  'runner-interrupted': (t) =>
    t(
      'factory.reasonDetail.runnerInterrupted',
      'The runner restarted or went offline while the agent worked on this step. The run keeps its step: the factory resumes the agent when the runner is back, however long that takes.',
    ),
  'account-limit': (t) =>
    t(
      'factory.reasonDetail.accountLimit',
      "The account that runs this factory's agents reached its usage limit while the agent worked on this step. The run keeps its step and its work: the factory continues the agent when the limit resets, or when you choose Resume now.",
    ),
  preparing: (t) =>
    t(
      'factory.reasonDetail.preparing',
      "The run's worktree is being prepared (its setup commands, such as installing dependencies) before its agent starts. It holds no agent slot meanwhile.",
    ),
  'preparing-queued': (t) =>
    t(
      'factory.reasonDetail.preparingQueued',
      "The run's setup waits for a place in its project's queue on the runner, so heavy setups do not all run at once. It holds no agent slot meanwhile.",
    ),
  'preparing-ready': (t) =>
    t(
      'factory.reasonDetail.preparingReady',
      "The run's worktree is ready. Its agent starts as soon as one of the factory's slots frees.",
    ),
  gate: (t, run) =>
    run.reason?.kind === 'gate'
      ? t(
          'factory.reasonDetail.gate',
          'The flow asks a member before it goes on: "{{message}}". Approve or reject it on the run; a rejection\'s comment goes to the next step that handles it.',
          { message: run.reason.message },
        )
      : '',
  'gate-rejected': (t, run) =>
    run.reason?.kind === 'gate-rejected' && run.reason.comment
      ? t(
          'factory.reasonDetail.gateRejected',
          'A member rejected this gate: "{{comment}}". No later step of the flow handles a rejection, so the run waits for you. Retry it once the change is addressed.',
          { comment: run.reason.comment },
        )
      : t(
          'factory.reasonDetail.gateRejectedNoComment',
          'A member rejected this gate. No later step of the flow handles a rejection, so the run waits for you. Retry it once the change is addressed.',
        ),
  'gate-timed-out': (t) =>
    t(
      'factory.reasonDetail.gateTimedOut',
      'Nobody answered this gate within its time limit, so the run stopped. Retry it to open the gate again.',
    ),
  'proof-impossible': (t) =>
    t(
      'factory.reasonDetail.proofImpossible',
      "The issue asks for a change of behavior, but the pull request changes only tests. The factory proves a fix by running its tests without the change, and here nothing else changed, so no proof was run. If the code is right and only its tests were wrong, say that only tests change: the factory then runs them several times and goes on. The repository's flow must allow it (`change_kinds`). Otherwise ask the agent for the fix.",
    ),
  'proof-runner-offline': (t) =>
    t(
      'factory.reasonDetail.proofRunnerOffline',
      "The factory runs the change's tests on your runner before it merges, and the runner stayed offline for longer than the factory waits. Nothing is wrong with the change. Retry the run once the runner is online: its regression proof runs again.",
    ),
  stacked: storedText,
  'merge-queue': storedText,
  'no-change': storedText,
  'not-pushed': storedText,
  'needs-info': storedText,
  'no-verdict': storedText,
  'pr-closed': storedText,
  'ci-blocked': storedText,
  'proof-failed-on-head': storedText,
  message: storedText,
} satisfies Record<FactoryRunReason['kind'], (t: TFunction, run: DetailRun) => string>;

/**
 * What a person needs to know about why a run stopped, beyond its short
 * reason: what the gate checked, what it found and what to do. The merge
 * gate's holds get an explanation (a high-risk change names its risk reasons);
 * any other reason is the server's own text. Null without a reason.
 */
export function factoryRunReasonDetail(t: TFunction, run: DetailRun): string | null {
  if (!run.reason) return null;
  const detail: ((t: TFunction, run: DetailRun) => string) | undefined =
    REASON_DETAIL[run.reason.kind];
  // A kind this client does not know (a newer server): a plain "Problem".
  return detail ? detail(t, run) : t('factoryBoard.problem.other', 'Problem');
}

const FINDING_SEVERITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 } as const;

/** The badge tone of a review finding's severity. */
export const FINDING_SEVERITY_TONE = {
  critical: 'danger',
  high: 'danger',
  medium: 'warning',
  low: 'neutral',
} as const;

/** A review's findings, the most severe first. */
export function findingsBySeverity(findings: readonly FactoryReviewFinding[]) {
  return findings.toSorted(
    (a, b) => FINDING_SEVERITY_RANK[a.severity] - FINDING_SEVERITY_RANK[b.severity],
  );
}

/** The run's review as a short label: the verdict of its newest reviewed commit, or null. */
export function factoryRunReviewLabel(
  t: TFunction,
  run: Pick<FactoryRun, 'reviews'>,
): { text: string; passed: boolean } | null {
  const last = run.reviews.at(-1);
  if (!last) return null;
  const passed = reviewAllowsMerge(last);
  return {
    passed,
    text: passed
      ? t('factory.review.passed', 'Review passed')
      : t('factory.review.failed', 'Review failed'),
  };
}

/**
 * Why a run's branch flow is a problem (issue #618), from the problem the
 * server decided: the pull request merges elsewhere, or the base is gone.
 */
export function factoryRunBranchProblemText(
  t: TFunction,
  problem: NonNullable<FactoryRun['branchProblem']>,
): string {
  switch (problem.kind) {
    case 'pr-base-mismatch':
      return t(
        'factoryBoard.branchFlow.prBaseMismatch',
        "The pull request merges into {{prBase}}, not the run's base {{baseBranch}}",
        { prBase: problem.prBase, baseBranch: problem.baseBranch },
      );
    case 'base-missing':
      return t('factory.wait.baseMissing', 'base branch `{{branch}}` no longer exists on GitHub', {
        branch: problem.branch,
      });
  }
}
