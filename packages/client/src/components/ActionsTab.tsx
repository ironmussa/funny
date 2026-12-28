import type { ActionJob, ActionRun, ActionStep, CICheck, PRDetail } from '@funny/shared';
import {
  ChevronRight,
  CircleDashed,
  ExternalLink,
  GitPullRequest,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { RunCommitBadge, RunNumberBadge, RunTiming } from '@/components/ActionRunParts';
import { ActionsFilters } from '@/components/ActionsFilters';
import { AuthorBadge } from '@/components/AuthorBadge';
import { BranchBadge } from '@/components/BranchBadge';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ListRowMenu } from '@/components/ListRowMenu';
import { PRBadge } from '@/components/PRBadge';
import { CheckIcon, MergeStatus, ReviewDecisionBadge } from '@/components/PRSummaryCard';
import {
  TabSearchRow,
  TabToolbar,
  TabToolbarExternalLink,
  TabToolbarRefresh,
  TabToolbarSpacer,
  tabCountLabel,
} from '@/components/review-pane/TabToolbar';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger, WithTooltip } from '@/components/ui/tooltip';
import { deleteActionRun, rerunFailedJobs } from '@/data/github-actions/actions';
import { useActionJobLog, useActionJobs, useActionRuns } from '@/data/github-actions/hooks';
import { refreshActionRuns } from '@/data/github-actions/queries';
import { usePRDetail, usePRPolling } from '@/data/pull-requests/hooks';
import { fetchPRDetail } from '@/data/pull-requests/queries';
import { createAnsiConverter } from '@/lib/ansi-to-html';
import { sortChecks } from '@/lib/ci-checks';
import type { PRState } from '@/lib/git-icons';
import {
  actionRunMatchesText,
  actionRunTrigger,
  canDeleteRun,
  canRerunFailed,
  checkTiming,
  EMPTY_ACTION_RUN_FILTERS,
  filterActionRuns,
  hasActiveActionRunFilters,
  type ActionRunFilters,
  formatActionDuration,
  isFailed,
  jobDurationMs,
  repoActionsUrl,
  runPullRequestUrl,
} from '@/lib/github-actions';
import { listRowClassName, listRowTitleClassName } from '@/lib/list-row-styles';
import { elapsedMinutesLabel } from '@/lib/thread-utils';
import { cn } from '@/lib/utils';
import { whilePending } from '@/lib/while-pending';

/**
 * The review pane's Actions tab: the repository's GitHub Actions runs (this
 * branch's, or every branch's), each run's jobs and steps, the end of a failed
 * job's log, and "re-run failed jobs". When the branch has a pull request, its
 * check summary (which also counts checks from apps other than Actions) sits on
 * top and opens into the full check list.
 */

interface ActionsTabProps {
  projectId: string;
  prNumber?: number;
  prUrl?: string;
  /** The branch the pane is on; without one the tab lists every branch. */
  currentBranch?: string;
  visible: boolean;
  /** A steer sharee sees the runs but cannot re-run them. */
  readOnly?: boolean;
}

export function ActionsTab({
  projectId,
  prNumber,
  prUrl,
  currentBranch,
  visible,
  readOnly = false,
}: ActionsTabProps) {
  const { t } = useTranslation();
  // Every branch (`null`) by default; `undefined` follows the pane's branch.
  const [picked, setPicked] = useState<string | null | undefined>(null);
  const [filters, setFilters] = useState<ActionRunFilters>(EMPTY_ACTION_RUN_FILTERS);
  const [search, setSearch] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const branch = picked === undefined ? (currentBranch ?? null) : picked;
  const { page, loading, error, rateLimited } = useActionRuns(
    projectId || undefined,
    branch,
    visible,
  );
  usePRPolling(projectId || undefined, prNumber, visible);

  if (!projectId) {
    return (
      <EmptyState
        icon={GitPullRequest}
        title={t('review.actions.noProject', 'Select a project to view its workflow runs')}
      />
    );
  }

  const handleRefresh = () => {
    refreshActionRuns(projectId, branch);
    if (prNumber) void fetchPRDetail(projectId, prNumber, { force: true });
  };
  const allRuns = page?.runs ?? [];
  const runs = filterActionRuns(allRuns, filters).filter((run) =>
    actionRunMatchesText(run, search, caseSensitive),
  );
  const filtered = hasActiveActionRunFilters(filters) || search.trim() !== '';
  const actionsUrl = repoActionsUrl(allRuns);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="actions-tab">
      <TabToolbar data-testid="actions-toolbar">
        <TabToolbarRefresh
          loading={loading}
          onRefresh={handleRefresh}
          data-testid="actions-refresh"
        />
        <ActionsFilters
          runs={allRuns}
          projectId={projectId}
          branch={branch}
          currentBranch={currentBranch}
          onBranchChange={setPicked}
          filters={filters}
          onFiltersChange={setFilters}
        />
        <TabToolbarSpacer />

        {rateLimited && <RateLimitedNotice />}
      </TabToolbar>

      <TabSearchRow
        trailing={
          actionsUrl ? (
            <TabToolbarExternalLink
              href={actionsUrl}
              label={t('review.actions.openOnGithub', 'Open Actions on GitHub')}
              data-testid="actions-open-github"
            />
          ) : null
        }
        query={search}
        onQueryChange={setSearch}
        caseSensitive={caseSensitive}
        onCaseSensitiveChange={setCaseSensitive}
        placeholder={t('review.actions.searchPlaceholder', 'Search runs…')}
        totalMatches={runs.length}
        resultLabel={tabCountLabel(runs.length, allRuns.length, (count) =>
          t('review.toolbarCount.runs', { count }),
        )}
        onClose={search ? () => setSearch('') : undefined}
        testIdPrefix="actions-search"
      />

      {/* The PR's checks under the search row, so every tab has toolbar, then search. */}
      {prNumber ? (
        <PRChecksSection projectId={projectId} prNumber={prNumber} prUrl={prUrl} />
      ) : null}

      <RunList
        projectId={projectId}
        runs={runs}
        loaded={page !== undefined}
        filtered={filtered}
        loading={loading}
        error={error}
        readOnly={readOnly}
        visible={visible}
      />
    </div>
  );
}

function RunList({
  projectId,
  runs,
  loaded,
  loading,
  error,
  readOnly,
  visible,
  filtered,
}: {
  projectId: string;
  runs: ActionRun[];
  loaded: boolean;
  /** A filter is on: an empty list says no run matches, not that there are none. */
  filtered: boolean;
  loading: boolean;
  error: string | null;
  readOnly: boolean;
  visible: boolean;
}) {
  const { t } = useTranslation();
  if (!loaded && loading) {
    return (
      <LoadingState
        testId="actions-loading"
        label={t('review.actions.loading', 'Loading workflow runs…')}
      />
    );
  }
  if (!loaded && error) {
    return (
      <EmptyState
        icon={CircleDashed}
        title={t('review.actions.loadFailed', 'Could not load workflow runs')}
        description={error}
      />
    );
  }
  if (runs.length === 0) {
    return (
      <EmptyState
        icon={CircleDashed}
        title={
          filtered
            ? t('review.actions.noMatchingRuns', 'No runs match the filters')
            : t('review.actions.noRuns', 'No workflow runs')
        }
      />
    );
  }
  return (
    <ScrollArea className="flex min-h-0 flex-1 flex-col">
      <div className="divide-sidebar-border flex flex-col divide-y" data-testid="actions-runs-list">
        {runs.map((run) => (
          <RunRow
            key={run.id}
            projectId={projectId}
            run={run}
            readOnly={readOnly}
            visible={visible}
          />
        ))}
      </div>
    </ScrollArea>
  );
}

// ── PR checks ───────────────────────────────────────────────

function PRChecksSection({
  projectId,
  prNumber,
  prUrl,
}: {
  projectId: string;
  prNumber: number;
  prUrl?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { detail } = usePRDetail(projectId, prNumber);
  const checks = detail ? sortChecks(detail.checks) : [];

  return (
    <div className="border-sidebar-border border-b">
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex items-center gap-2 px-3 py-1.5 text-xs">
          {/* The PR number links to GitHub, so it sits between the two halves of the toggle. */}
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex shrink-0 items-center gap-2"
              aria-label={t('review.ci.toggleChecks', 'Show CI checks')}
              data-testid="actions-pr-checks-toggle"
            >
              <ChevronRight
                className={cn(
                  'icon-sm text-muted-foreground shrink-0 transition-transform',
                  open && 'rotate-90',
                )}
              />
              <GitPullRequest className="icon-sm text-muted-foreground shrink-0" />
            </button>
          </CollapsibleTrigger>
          <PRBadge
            prNumber={prNumber}
            prState={cachedPRState(detail)}
            prUrl={prUrl}
            projectId={projectId}
            data-testid="actions-pr-number"
          />
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
              tabIndex={-1}
              data-testid="actions-pr-checks-summary"
            >
              {detail && checks.length > 0 ? (
                <CISummaryCounts detail={detail} total={checks.length} />
              ) : (
                <span className="text-muted-foreground truncate">
                  {t('review.ci.noChecks', 'No CI checks reported for this PR')}
                </span>
              )}
            </button>
          </CollapsibleTrigger>
          {detail && <ReviewDecisionBadge decision={detail.review_decision} />}
          {detail && <MergeStatus mergeable={detail.mergeable_state} merged={detail.merged} />}
          {prUrl && (
            <a
              href={prUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t('review.ci.openOnGithub', 'Open PR on GitHub')}
              className="text-muted-foreground hover:text-foreground shrink-0"
              data-testid="actions-pr-open-github"
            >
              <ExternalLink className="size-3" />
            </a>
          )}
        </div>
        <CollapsibleContent>
          {open && (
            <div className="flex flex-col pb-1" data-testid="ci-checks-list">
              {checks.map((check) => (
                <CICheckRow key={check.id} check={check} />
              ))}
            </div>
          )}
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

/** `#N`, a link to the pull request on GitHub when its URL is known. */
/** A PR's state from its cached detail; an uncached PR shows as open. */
function cachedPRState(detail: PRDetail | undefined): PRState {
  if (detail?.merged) return 'MERGED';
  if (detail?.state === 'closed') return 'CLOSED';
  return 'OPEN';
}

function CISummaryCounts({ detail, total }: { detail: PRDetail; total: number }) {
  const { t } = useTranslation();
  return (
    <span className="truncate font-medium" data-testid="ci-summary-counts">
      {t('review.ci.passedCount', '{{passed}}/{{total}} passed', {
        passed: detail.checks_passed,
        total,
      })}
      {detail.checks_failed > 0 && (
        <span className="text-status-error ml-1.5">
          {t('review.ci.failedCount', '{{count}} failed', { count: detail.checks_failed })}
        </span>
      )}
      {detail.checks_pending > 0 && (
        <span className="text-status-pending ml-1.5">
          {t('review.ci.pendingCount', '{{count}} pending', { count: detail.checks_pending })}
        </span>
      )}
    </span>
  );
}

function CICheckRow({ check }: { check: CICheck }) {
  return (
    <div
      className="flex items-center gap-2 py-1 pr-3 pl-9 text-xs"
      data-testid={`ci-check-${check.id}`}
    >
      <CheckIcon check={check} />
      <span className="truncate">{check.name}</span>
      {check.app_name && <span className="text-muted-foreground shrink-0">({check.app_name})</span>}
      <div className="min-w-0 flex-1" />
      <CICheckTime check={check} />
      {check.html_url && (
        <a
          href={check.html_url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Open ${check.name} check details`}
          className="text-muted-foreground hover:text-foreground shrink-0"
          data-testid={`ci-check-link-${check.id}`}
        >
          <ExternalLink className="size-3" />
        </a>
      )}
    </div>
  );
}

/** "started 5m ago" while a check runs, its duration once it finished. */
function CICheckTime({ check }: { check: CICheck }) {
  const { t } = useTranslation();
  const timing = checkTiming(check);
  if (!timing) return null;
  let label: string;
  if (timing.kind === 'took') {
    label = formatActionDuration(timing.durationMs);
  } else {
    const minutes = Math.floor(timing.elapsedMs / 60_000);
    label =
      minutes < 1
        ? t('review.ci.startedJustNow', 'started just now')
        : t('review.ci.startedAgo', {
            time: elapsedMinutesLabel(minutes, t),
            defaultValue: 'started {{time}} ago',
          });
  }
  return (
    <span
      className="text-muted-foreground shrink-0 tabular-nums"
      data-testid={`ci-check-time-${check.id}`}
    >
      {label}
    </span>
  );
}

// ── Runs ────────────────────────────────────────────────────

function RunRow({
  projectId,
  run,
  readOnly,
  visible,
}: {
  projectId: string;
  run: ActionRun;
  readOnly: boolean;
  visible: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const canRerun = !readOnly && canRerunFailed(run);
  const canDelete = !readOnly && canDeleteRun(run);

  const handleRerun = async () => {
    await whilePending(setRerunning, async () => {
      try {
        await rerunFailedJobs(projectId, run.id);
        toast.success(t('review.actions.rerunStarted', 'Re-running failed jobs'));
      } catch (error) {
        toast.error(
          t('review.actions.rerunFailed', 'Could not re-run: {{message}}', {
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    });
  };

  const handleDelete = async () => {
    await whilePending(setDeleting, async () => {
      try {
        await deleteActionRun(projectId, run.id);
        setConfirmingDelete(false);
        toast.success(t('review.actions.runDeleted', 'Workflow run deleted'));
      } catch (error) {
        toast.error(
          t('review.actions.deleteRunFailed', 'Could not delete the run: {{message}}', {
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    });
  };

  return (
    <Collapsible open={open} onOpenChange={setOpen} data-testid={`actions-run-${run.id}`}>
      <div className={listRowClassName}>
        <div className="flex min-w-0 flex-1 items-start gap-2">
          {/* The chevron, icon and title expand the run; the lines below hold links. */}
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex shrink-0 items-start gap-1 pt-1"
              aria-label={run.display_title}
              data-testid={`actions-run-toggle-${run.id}`}
            >
              <ChevronRight
                className={cn(
                  'icon-sm text-muted-foreground shrink-0 transition-transform',
                  open && 'rotate-90',
                )}
              />
              <CheckIcon check={run} />
            </button>
          </CollapsibleTrigger>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-1.5">
              <RunNumberBadge run={run} />
              <WithTooltip label={run.display_title}>
                <CollapsibleTrigger asChild>
                  <button
                    type="button"
                    className={cn(
                      listRowTitleClassName,
                      'min-w-0 truncate text-left text-sm font-normal',
                    )}
                    tabIndex={-1}
                    data-testid={`actions-run-title-${run.id}`}
                  >
                    {run.display_title}
                  </button>
                </CollapsibleTrigger>
              </WithTooltip>
            </span>
            <RunTrigger projectId={projectId} run={run} />
            <RunBranchAndCommit run={run} />
          </span>
        </div>
        {canRerun || canDelete ? (
          <ListRowMenu
            testId={`actions-run-menu-${run.id}`}
            time={<RunTiming run={run} />}
            busy={rerunning || deleting}
          >
            {canRerun && (
              <DropdownMenuItem
                disabled={rerunning}
                onClick={() => void handleRerun()}
                data-testid={`actions-run-rerun-${run.id}`}
              >
                <RotateCcw />
                {t('review.actions.rerun', 'Re-run failed jobs')}
              </DropdownMenuItem>
            )}
            {canDelete && (
              <DropdownMenuItem
                variant="destructive"
                disabled={deleting}
                onClick={() => setConfirmingDelete(true)}
                data-testid={`actions-run-delete-${run.id}`}
              >
                <Trash2 />
                {t('review.actions.deleteRun', 'Delete workflow run')}
              </DropdownMenuItem>
            )}
          </ListRowMenu>
        ) : (
          // No action to offer: the row keeps its timing, without a ⋮.
          <span className="text-muted-foreground text-2xs min-w-10 shrink-0 tabular-nums">
            <RunTiming run={run} />
          </span>
        )}
      </div>
      <CollapsibleContent>
        {open && <RunJobs projectId={projectId} run={run} visible={visible} />}
      </CollapsibleContent>
      <ConfirmDialog
        open={confirmingDelete}
        onOpenChange={(next) => !next && !deleting && setConfirmingDelete(false)}
        title={t('review.actions.deleteRunTitle', 'Delete this workflow run?')}
        description={t(
          'review.actions.deleteRunDescription',
          '{{workflow}} #{{number}} and its logs are deleted from GitHub. This cannot be undone.',
          { workflow: run.name, number: run.run_number },
        )}
        confirmLabel={t('review.actions.deleteRunConfirm', 'Delete run')}
        cancelLabel={t('common.cancel', 'Cancel')}
        loading={deleting}
        onCancel={() => setConfirmingDelete(false)}
        onConfirm={() => void handleDelete()}
      />
    </Collapsible>
  );
}

/**
 * Under a run's title, as on GitHub's run list: the workflow, what triggered
 * it and who. A pull request is the PR chip and the actor the author chip, the
 * same widgets as the Pull Requests list. The run number is the title's chip.
 */
function RunTrigger({ projectId, run }: { projectId: string; run: ActionRun }) {
  const { t } = useTranslation();
  const trigger = actionRunTrigger(run.event);
  const login = trigger === 'schedule' ? null : (run.actor?.login ?? null);
  const pr = trigger === 'pull_request' ? run.pull_request_number : null;

  return (
    <span
      className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-1"
      data-testid={`actions-run-trigger-${run.id}`}
    >
      <span className="min-w-0 truncate">
        <span className="text-foreground/80 font-medium">{run.name}</span>:{' '}
        {triggerLabel(trigger, run.event, t)}
      </span>
      {pr !== null && <RunPullRequestChip projectId={projectId} run={run} prNumber={pr} />}
      {login ? (
        <>
          <span>{t('review.actions.triggeredBy', 'by')}</span>
          <AuthorBadge
            name={login}
            avatarUrl={run.actor?.avatar_url || null}
            githubLogin={login}
            size="xs"
            data-testid={`actions-run-actor-${run.id}`}
          />
        </>
      ) : null}
    </span>
  );
}

/**
 * The run's pull request as the PR chip. Its state color comes from the PR
 * already cached by another view (never fetched here, one request per row
 * would be too many); an uncached PR shows as open.
 */
function RunPullRequestChip({
  projectId,
  run,
  prNumber,
}: {
  projectId: string;
  run: ActionRun;
  prNumber: number;
}) {
  const { detail } = usePRDetail(projectId, prNumber);
  return (
    <PRBadge
      prNumber={prNumber}
      prState={cachedPRState(detail)}
      prUrl={runPullRequestUrl(run) ?? undefined}
      projectId={projectId}
      data-testid={`actions-run-pr-${run.id}`}
    />
  );
}

function triggerLabel(
  trigger: ReturnType<typeof actionRunTrigger>,
  event: string,
  t: ReturnType<typeof useTranslation>['t'],
): string {
  switch (trigger) {
    case 'push':
      return t('review.actions.trigger.push', 'Push');
    case 'pull_request':
      return t('review.actions.trigger.pullRequest', 'Pull request');
    case 'schedule':
      return t('review.actions.trigger.schedule', 'Scheduled');
    case 'workflow_dispatch':
      return t('review.actions.trigger.manual', 'Manually run');
    case 'workflow_run':
      return t('review.actions.trigger.workflowRun', 'Workflow run');
    case 'merge_group':
      return t('review.actions.trigger.mergeGroup', 'Merge group');
    case 'release':
      return t('review.actions.trigger.release', 'Release');
    default:
      return event;
  }
}

/** The run's branch and its commit; its timing is at the row's right edge. */
function RunBranchAndCommit({ run }: { run: ActionRun }) {
  return (
    <span className="text-muted-foreground mt-0.5 flex min-w-0 items-center gap-2">
      {run.head_branch ? (
        <BranchBadge branch={run.head_branch} size="xs" className="min-w-0 shrink" />
      ) : null}
      <RunCommitBadge run={run} />
    </span>
  );
}

function RunJobs({
  projectId,
  run,
  visible,
}: {
  projectId: string;
  run: ActionRun;
  visible: boolean;
}) {
  const { t } = useTranslation();
  const { jobs, loading, error } = useActionJobs(projectId, run, visible);
  if (!jobs) {
    return (
      <div
        className="text-muted-foreground pr-3 pb-2 pl-7 text-xs"
        data-testid={`actions-jobs-${run.id}`}
      >
        {error ?? (loading ? t('review.actions.loadingJobs', 'Loading jobs…') : null)}
      </div>
    );
  }
  return (
    <div className="flex flex-col pb-2" data-testid={`actions-jobs-${run.id}`}>
      {jobs.map((job) => (
        <JobRow key={job.id} projectId={projectId} job={job} />
      ))}
    </div>
  );
}

/**
 * A job and its steps. Every job starts closed, a failed one too: a run has many
 * jobs, and their icons already say which failed. A click on its line opens it. A failed job also offers the end of its log.
 */
function JobRow({ projectId, job }: { projectId: string; job: ActionJob }) {
  const { t } = useTranslation();
  const failed = isFailed(job);
  const [open, setOpen] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const duration = jobDurationMs(job);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="flex flex-col text-xs" data-testid={`actions-job-${job.id}`}>
        <div className="flex items-center gap-2 py-1 pr-3 pl-7">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
              aria-label={job.name}
              data-testid={`actions-job-toggle-${job.id}`}
            >
              <ChevronRight
                className={cn(
                  'icon-xs text-muted-foreground shrink-0 transition-transform',
                  open && 'rotate-90',
                )}
              />
              <CheckIcon check={job} />
              <span className="truncate">{job.name}</span>
              {duration !== null && (
                <span className="text-muted-foreground shrink-0 tabular-nums">
                  {formatActionDuration(duration)}
                </span>
              )}
            </button>
          </CollapsibleTrigger>
          {failed && (
            <Button
              variant="muted"
              size="2xs"
              onClick={() => setShowLog((v) => !v)}
              className="shrink-0"
              data-testid={`actions-job-log-toggle-${job.id}`}
            >
              {showLog
                ? t('review.actions.hideLog', 'Hide log')
                : t('review.actions.showLog', 'Show log')}
            </Button>
          )}
        </div>
        <CollapsibleContent>
          {job.steps.map((step) => (
            <JobStepRow key={step.number} jobId={job.id} step={step} />
          ))}
        </CollapsibleContent>
        {showLog && <JobLog projectId={projectId} jobId={job.id} />}
      </div>
    </Collapsible>
  );
}

/** One step of a job: its state, name and duration. A failed one stands out. */
function JobStepRow({ jobId, step }: { jobId: number; step: ActionStep }) {
  const duration = jobDurationMs(step);
  const failed = isFailed(step);
  return (
    <div
      className={cn(
        'flex items-center gap-2 py-0.5 pr-3 pl-16',
        failed ? 'text-foreground' : 'text-muted-foreground',
      )}
      data-testid={`actions-job-${jobId}-step-${step.number}`}
      data-failed={failed || undefined}
    >
      <CheckIcon check={step} />
      <span className="truncate">{step.name}</span>
      <div className="min-w-0 flex-1" />
      {duration !== null && (
        <span className="text-muted-foreground shrink-0 tabular-nums">
          {formatActionDuration(duration)}
        </span>
      )}
    </div>
  );
}

/** Job logs carry the tool's own colors; the converter escapes HTML. */
const logConverter = createAnsiConverter({
  fg: 'hsl(var(--muted-foreground))',
  bg: 'transparent',
  newline: false,
});

function JobLog({ projectId, jobId }: { projectId: string; jobId: number }) {
  const { t } = useTranslation();
  const { log, loading, error } = useActionJobLog(projectId, jobId);
  const html = useMemo(() => (log ? logConverter.toHtml(log.lines.join('\n')) : ''), [log]);
  if (!log) {
    return (
      <div className="text-muted-foreground py-1 pr-3 pl-12">
        {error ?? (loading ? t('review.actions.loadingLog', 'Loading log…') : null)}
      </div>
    );
  }
  return (
    <div className="py-1 pr-3 pl-12">
      {log.truncated && (
        <div className="text-muted-foreground pb-1">
          {t('review.actions.logTruncated', 'Showing the last lines up to the error')}
        </div>
      )}
      <pre
        className="bg-muted/40 text-muted-foreground max-h-80 overflow-auto rounded px-2 py-1 font-mono whitespace-pre-wrap"
        data-testid={`actions-job-log-${jobId}`}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}

// ── Toolbar ─────────────────────────────────────────────────

function RateLimitedNotice() {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger>
        <span className="text-status-warning">{t('review.ci.rateLimited', 'Rate limited')}</span>
      </TooltipTrigger>
      <TooltipContent>
        {t('review.ci.rateLimitedHint', 'GitHub API rate limit reached. Polling paused.')}
      </TooltipContent>
    </Tooltip>
  );
}
