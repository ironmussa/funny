import type { Activity } from '@funny/shared';
import {
  ACTIVITY_KINDS,
  type ActivityInput,
  type ActivityKind,
  isActivityKind,
} from '@funny/shared/activities';

/**
 * What a click on an activity opens (track-background-activities): the thing
 * the row is about (a thread, a pull request, an automation…). This table is
 * the one place that says it; `components/sidebar/open-activity-target.ts`
 * opens what it answers. Opening never runs, approves or changes anything.
 *
 * Every kind has an entry: `null` when there is nothing useful to open, and
 * then the row is not clickable. A target function answers `null` for the
 * same reason (its thread is gone, its input names no pull request).
 */

/** The tools a row opens beside its thread or its project. */
type TargetTool = 'changes' | 'worktrees' | 'prs' | 'issues' | 'actions';

export type ActivityTarget =
  | { to: 'thread'; threadId: string; tool?: TargetTool }
  | { to: 'project'; projectId: string; tool?: TargetTool }
  | { to: 'factorySettings'; projectId: string }
  /** `review`: its change waits for approval, so its review dialog opens. */
  | { to: 'automation'; projectId: string; automationId: string; review: boolean }
  | { to: 'pr' | 'issue'; projectId: string; number: number }
  /** The newest run of an issue. */
  | { to: 'factoryRun'; projectId: string; issueNumber: number }
  | { to: 'factory' }
  | { to: 'lanes' };

/** An activity with its input parsed by its kind's schema. */
interface Source<K extends ActivityKind> {
  activity: Activity;
  input: ActivityInput<K>;
  /** Ended without doing what it was asked. */
  failed: boolean;
  /** Its thread, when it is still listed. */
  threadId: string | null;
  hasThread: (threadId: string) => boolean;
}

type TargetOf<K extends ActivityKind> = (source: Source<K>) => ActivityTarget | null;

type AnySource = Pick<Source<ActivityKind>, 'activity' | 'threadId'>;

const itsThread = ({ threadId }: AnySource): ActivityTarget | null =>
  threadId ? { to: 'thread', threadId } : null;

const itsProject = ({ activity }: AnySource, tool?: TargetTool): ActivityTarget | null =>
  activity.projectId ? { to: 'project', projectId: activity.projectId, tool } : null;

/** Its thread, or its project once the thread is gone. */
const threadOrProject = (source: AnySource): ActivityTarget | null =>
  itsThread(source) ?? itsProject(source);

const githubItem = (
  { activity }: AnySource,
  to: 'pr' | 'issue',
  number: number | null | undefined,
): ActivityTarget | null =>
  activity.projectId && number ? { to, projectId: activity.projectId, number } : null;

/** The run of the issue it names; the factory view for a run without an issue. */
const factoryRun = (source: AnySource & { input: { issueNumber?: number } }): ActivityTarget => {
  const { projectId } = source.activity;
  const { issueNumber } = source.input;
  return projectId && issueNumber
    ? { to: 'factoryRun', projectId, issueNumber }
    : { to: 'factory' };
};

const factorySettings = ({ activity }: AnySource): ActivityTarget | null =>
  activity.projectId ? { to: 'factorySettings', projectId: activity.projectId } : null;

const automation = (
  { activity, input }: AnySource & { input: { automationId: string } },
  review = false,
): ActivityTarget | null =>
  activity.projectId
    ? { to: 'automation', projectId: activity.projectId, automationId: input.automationId, review }
    : null;

/** A cleanup that worked leaves nothing to see; one that failed leaves a worktree to remove. */
const leftoverWorktrees = (source: AnySource & { failed: boolean }): ActivityTarget | null =>
  source.failed ? itsProject(source, 'worktrees') : null;

const agentIssue = (source: AnySource & { input: { issueNumber?: number } }) =>
  githubItem(source, 'issue', source.input.issueNumber) ?? itsThread(source);

/** The one issue a labelling changed, read from its effects (`#12`). */
function onlyLabelledIssue(activity: Activity): number | null {
  const labelled = (activity.effects ?? []).filter(({ effect }) => effect === 'issue-labeled');
  return labelled.length === 1 ? Number(/^#(\d+)$/.exec(labelled[0].target)?.[1] ?? 0) : null;
}

function githubWrite(source: Source<'github.write'>): ActivityTarget | null {
  const { activity, input, failed } = source;
  switch (input.action) {
    case 'pr-merge':
    case 'pr-revert-file':
    case 'pr-bulk':
      return githubItem(source, 'pr', input.prNumber) ?? itsProject(source, 'prs');
    case 'issue-label':
      return (
        githubItem(source, 'issue', onlyLabelledIssue(activity)) ?? itsProject(source, 'issues')
      );
    case 'issue-bulk':
      return itsProject(source, 'issues');
    case 'repo-publish':
      return itsProject(source);
    // What was deleted cannot be opened; what could not be is still in its list.
    case 'issue-delete':
      return failed ? itsProject(source, 'issues') : null;
    case 'run-delete':
      return failed ? itsProject(source, 'actions') : null;
  }
}

type TargetTable = { [K in ActivityKind]: TargetOf<K> | null };

const TARGETS: TargetTable = {
  // A failed clone has Retry, which opens its form (`activity-retry.ts`).
  'project.clone': ({ activity }) =>
    activity.status === 'succeeded' && activity.resultRef?.projectId
      ? { to: 'project', projectId: activity.resultRef.projectId }
      : null,
  'worktree.setup': threadOrProject,
  'git.workflow': (source) =>
    source.threadId
      ? { to: 'thread', threadId: source.threadId, tool: 'changes' }
      : itsProject(source),
  'workspace.cleanup': leftoverWorktrees,
  'workspace.prune': leftoverWorktrees,
  'branch.delete': null,
  'checkout.switch': threadOrProject,
  'sandbox.provision': threadOrProject,
  'sandbox.stop': itsThread,
  'sandbox.wake': itsThread,
  'sandbox.destroy': itsThread,
  'factory.merge': (source) => githubItem(source, 'pr', source.input.prNumber),
  'factory.close-pr': (source) => githubItem(source, 'pr', source.input.prNumber),
  'factory.disabled': factorySettings,
  'factory.stop': factoryRun,
  'factory.retry': factoryRun,
  'factory.mark-done': factoryRun,
  'factory.hold': factoryRun,
  'factory.release': factoryRun,
  'factory.split': factoryRun,
  'factory.approve-merge': factoryRun,
  'factory.spec_approved': factoryRun,
  'factory.spec_reopened': factoryRun,
  'factory.approval-moved': factoryRun,
  'factory.close_parent': (source) => githubItem(source, 'issue', source.input.issueNumber),
  'factory.send': () => ({ to: 'factory' }),
  'factory.ci_rerun': (source) =>
    source.input.issueNumber ? factoryRun(source) : githubItem(source, 'pr', source.input.prNumber),
  'factory.base_recheck': () => ({ to: 'factory' }),
  'factory.flaky_issue': (source) => githubItem(source, 'issue', source.input.issueNumber),
  'factory.trigger_skipped': factorySettings,
  'factory.lane_sync': () => ({ to: 'lanes' }),
  'factory.finish_lane': (source) => {
    const { stage, prNumber } = source.input;
    const waits = stage === 'needs_human' || stage === 'resolving';
    return (waits ? null : githubItem(source, 'pr', prNumber)) ?? { to: 'lanes' };
  },
  'factory.lane_review_follow_up': (source) =>
    githubItem(source, 'issue', source.input.issue) ??
    githubItem(source, 'pr', source.input.prNumber),
  'factory.setup_push': factorySettings,
  'factory.setup_pr': (source) =>
    githubItem(source, 'pr', source.input.prNumber) ?? factorySettings(source),
  'agents.stopped': null,
  'automation.unscheduled': (source) => automation(source),
  // Recorded as failed only while the owner has to approve the change.
  'automation.definition_changed': (source) => automation(source, source.failed),
  'automation.save_to_repository': (source) => automation(source),
  'automation.skipped': (source) => automation(source),
  'automation.close_parent': (source) => githubItem(source, 'issue', source.input.issueNumber),
  'agent.issue_create': agentIssue,
  'agent.issue_comment': agentIssue,
  'agent.issue_update': agentIssue,
  'github.write': githubWrite,
  // Its row has Restore.
  'git.destructive': null,
  // The thread that received it, where a held message waits for its owner.
  'thread.message': ({ input, hasThread }) =>
    hasThread(input.toThreadId) ? { to: 'thread', threadId: input.toThreadId } : null,
  'browser.install': null,
  'pipeline.run': itsThread,
};

function targetOfKind<K extends ActivityKind>(
  kind: K,
  activity: Activity,
  hasThread: (threadId: string) => boolean,
): ActivityTarget | null {
  const target: TargetOf<K> | null = TARGETS[kind];
  if (!target) return null;
  const parsed = ACTIVITY_KINDS[kind].input.safeParse(activity.input);
  if (!parsed.success) return null;
  return target({
    activity,
    // SAFETY: parsed by the schema of this same kind.
    input: parsed.data as ActivityInput<K>,
    failed: activity.status === 'failed' || activity.status === 'interrupted',
    threadId: activity.threadId && hasThread(activity.threadId) ? activity.threadId : null,
    hasThread,
  });
}

/** What a click on the activity opens, or null when its row is not clickable. */
export function activityTarget(
  activity: Activity,
  hasThread: (threadId: string) => boolean,
): ActivityTarget | null {
  return isActivityKind(activity.kind) ? targetOfKind(activity.kind, activity, hasThread) : null;
}

/** The translation key that says what the click opens (`activity.open.*`). */
export function activityTargetLabelKey(target: ActivityTarget): string {
  return `activity.open.${target.to === 'automation' && target.review ? 'review' : target.to}`;
}
