import type {
  GitCheckoutChange,
  GitRefsUpdatedChange,
  WSGitRefsUpdatedData,
  WSGitStatusData,
} from '@funny/shared';

import {
  fetchForThread,
  fetchProjectStatus,
  fetchForProject,
  applyGitStatusEvent,
  markGitStatusStale,
  refetchThreadStatuses,
  shownThreadsIn,
  shownThreadsOn,
  type MovedRefs,
} from '@/data/git/actions';
import { viewCheckoutKey } from '@/data/git/ask';
import { gitWorkflowEnded } from '@/data/git/commands';
import { readThreadGitStatus } from '@/data/git/read';
import { isProjectRootShown } from '@/data/git/scopes';
import { fetchProjectBranches } from '@/data/projects/branches';
import { readThreadRow } from '@/data/threads/read';
import {
  notifyGitHistoryChanged,
  notifyUncommittedStatsChanged,
} from '@/lib/git-history-invalidation';
import { focusedThreadId } from '@/lib/thread-focus';
import { getProjectIdForThread } from '@/stores/thread-store-internals';

import { notifyReviewDirty } from './ws-event-dispatch-shared';

// Git status, refs and workflow-progress realtime handlers.

export function handleGitStatus(threadId: string, data: WSGitStatusData): void {
  // Fresh server state; also makes the matching request caches stale.
  applyGitStatusEvent(data.statuses, { prOnly: !!data.prOnly });
  // PR-lookup updates don't touch the working tree — refetching the diff
  // summary for them only repeats an expensive request.
  if (!data.prOnly) notifyReviewDirty(threadId, keysOf(data.checkouts));
}

const keysOf = (checkouts: readonly GitCheckoutChange[] | undefined) =>
  checkouts?.map(({ key }) => key);

export function handleGitRefsUpdated(threadId: string, data: WSGitRefsUpdatedData): void {
  // A background recompute on the runtime found that a value it served stale
  // has changed: refetch only the views named in `changed`.
  const changed = data.changed;
  if (changed && !changed.includes('status')) {
    refetchChangedGitViews(threadId, data, changed);
    return;
  }
  const checkouts = changed && keysOf(data.checkouts);
  if (checkouts) refetchCheckouts(data.projectId, new Set(checkouts));
  else refetchGitStatusAfterRefsMoved(data.projectId);
}

function refetchChangedGitViews(
  threadId: string,
  { projectId, branches, checkouts, movedBranches, movedWorktrees }: WSGitRefsUpdatedData,
  changed: readonly GitRefsUpdatedChange[],
): void {
  // Thread-mode panes key on the thread id, project-mode panes on the project id.
  if (changed.includes('diff')) notifyReviewDirty(threadId || projectId, keysOf(checkouts));
  if (changed.includes('branches')) void fetchProjectBranches(projectId, { force: true });
  if (changed.includes('history')) {
    notifyGitHistoryChanged(threadId || projectId);
    // About one thread it is a pull request badge; about the project, a ref moved.
    if (!threadId) {
      const named = movedBranches && {
        branches: new Set(movedBranches),
        worktrees: new Set(movedWorktrees),
      };
      refreshListedStatuses(projectId, named ?? 'all');
    }
  }
  if (changed.includes('uncommitted-stats')) {
    notifyUncommittedStatsChanged(threadId || projectId, branches);
  }
}

/** Between two reads of one project's listed statuses: agents commit in bursts. */
const LISTED_STATUS_INTERVAL_MS = 10_000;
/** What moved, or `all` when an event could not name it. */
type Moved = MovedRefs | 'all';
/** Projects read within the interval, with what moved again meanwhile. */
const recentlyListed = new Map<string, Moved | null>();

function mergeMoved(a: Moved | null, b: Moved): Moved {
  if (a === null) return b;
  if (a === 'all' || b === 'all') return 'all';
  return {
    branches: new Set([...a.branches, ...b.branches]),
    worktrees: new Set([...a.worktrees, ...b.worktrees]),
  };
}

/**
 * Read again the status of the project's threads on screen that the move can
 * concern, idle ones included: no agent reports a commit made on their branch
 * or their base. An event of an older runner names nothing: every thread then.
 * At once, then at most once per interval, the last change always included.
 */
function refreshListedStatuses(projectId: string, moved: Moved): void {
  const waiting = recentlyListed.get(projectId);
  if (waiting !== undefined) {
    recentlyListed.set(projectId, mergeMoved(waiting, moved));
    return;
  }
  if (moved === 'all') {
    void fetchForProject(projectId, true);
  } else {
    const threadIds = shownThreadsOn(projectId, moved);
    // Nothing asked, so the next move is still read at once.
    if (threadIds.length === 0) return;
    void refetchThreadStatuses(projectId, threadIds);
  }
  recentlyListed.set(projectId, null);
  setTimeout(() => {
    const movedAgain = recentlyListed.get(projectId);
    recentlyListed.delete(projectId);
    if (movedAgain) refreshListedStatuses(projectId, movedAgain);
  }, LISTED_STATUS_INTERVAL_MS);
}

/** Read again the folders the runner names, for the views that show them. */
function refetchCheckouts(projectId: string, checkouts: ReadonlySet<string>): void {
  markGitStatusStale([projectId]);
  const focusedId = focusedThreadId();
  const focused = focusedId && readThreadRow(focusedId);
  // One of its own request too (a sandbox, a thread that names no branch).
  if (focused && checkouts.has(viewCheckoutKey({ threadId: focusedId, projectModeId: null }))) {
    void fetchForThread(focusedId, true);
  }
  const root = viewCheckoutKey({ threadId: undefined, projectModeId: projectId });
  if (checkouts.has(root) && isProjectRootShown(projectId))
    void fetchProjectStatus(projectId, true);
  const threadIds = shownThreadsIn(projectId, checkouts);
  if (threadIds.length > 0) void refetchThreadStatuses(projectId, threadIds);
}

function refetchGitStatusAfterRefsMoved(projectId: string): void {
  // A background `git fetch` advanced the remote-tracking refs (origin may
  // have new commits). Re-fetch status through the normal — now cache-fresh
  // — path so the incoming-commit count surfaces without a second manual
  // refresh. The store's staleness guard keeps a late stale response from
  // overwriting this fresh one.
  //
  // The notice names no checkout, so every one of the project's on screen is
  // read again: its threads in one request, which answers for the open thread
  // too unless that one needs its own, and its folder when a view shows it.
  markGitStatusStale([projectId]);
  const focusedId = focusedThreadId();
  if (focusedId && getProjectIdForThread(focusedId) === projectId) {
    void fetchForThread(focusedId, true);
  }
  if (isProjectRootShown(projectId)) void fetchProjectStatus(projectId, true);
  void fetchForProject(projectId);
}

/** Delay before a completed workflow's progress entry is closed, keyed by thread. */
const COMPLETED_WORKFLOW_CLOSE_MS = 1500;
const pendingWorkflowCloses = new Map<string, ReturnType<typeof setTimeout>>();

function cancelPendingWorkflowClose(threadId: string) {
  const timer = pendingWorkflowCloses.get(threadId);
  if (timer === undefined) return;
  clearTimeout(timer);
  pendingWorkflowCloses.delete(threadId);
}

export function handleGitWorkflowProgress(threadId: string, data: any) {
  import('@/stores/commit-progress-store').then(({ useCommitProgressStore }) => {
    const store = useCommitProgressStore.getState();
    const { status: wfStatus, title, action, steps, workflowId } = data;
    const current = store.activeCommits[threadId]?.workflowId;
    if (workflowId && current && current !== workflowId) {
      if (pendingWorkflowCloses.has(threadId)) {
        // The entry is a finished run kept on screen for its close delay; this
        // event is a newer run's (one that failed during setup sends `failed`
        // without `started`). End the finished one now and handle this one.
        cancelPendingWorkflowClose(threadId);
        store.finishCommit(threadId, current);
      } else if (wfStatus !== 'started') {
        // An event of an earlier run (another one has started since): it must
        // not touch the current run's steps, its close timer, or open a
        // failure modal.
        return;
      }
    }

    if (wfStatus === 'started') {
      // A restart within the close delay must not be closed by the previous run's timer.
      cancelPendingWorkflowClose(threadId);
      store.startCommit(threadId, title, steps, action, workflowId);
    } else if (wfStatus === 'step_update') {
      store.replaceSteps(threadId, steps, workflowId);
    } else if (wfStatus === 'completed') {
      store.replaceSteps(threadId, steps, workflowId);
      cancelPendingWorkflowClose(threadId);
      const timer = setTimeout(() => {
        pendingWorkflowCloses.delete(threadId);
        store.finishCommit(threadId, workflowId, action);
      }, COMPLETED_WORKFLOW_CLOSE_MS);
      pendingWorkflowCloses.set(threadId, timer);
    } else if (wfStatus === 'failed') {
      cancelPendingWorkflowClose(threadId);
      store.replaceSteps(threadId, steps, workflowId);
      store.setFailedWorkflow({
        title: title || 'Git operation failed',
        steps: steps ?? [],
        action: action ?? '',
      });
      store.finishCommit(threadId, workflowId, action);
    }
  });

  if (data.status === 'completed' || data.status === 'failed') {
    gitWorkflowEnded(threadId);
  }
  if (
    data.status === 'completed' &&
    (data.action === 'push' ||
      data.action === 'create-pr' ||
      data.action === 'commit-pr' ||
      data.action === 'commit-merge')
  ) {
    import('@/data/pull-requests/queries').then(({ invalidatePR }) => {
      const thread = readThreadRow(threadId);
      if (thread) {
        const prNum = readThreadGitStatus(threadId)?.prNumber;
        if (prNum) {
          invalidatePR(thread.projectId, prNum);
        }
      }
    });
  }
}
