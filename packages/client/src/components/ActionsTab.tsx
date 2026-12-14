import type { ActionJob, ActionRun, CICheck, PRDetail } from '@funny/shared';
import { ChevronRight, CircleDashed, ExternalLink, GitPullRequest, RotateCcw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ActionsFilters } from '@/components/ActionsFilters';
import { AuthorBadge } from '@/components/AuthorBadge';
import { BranchBadge } from '@/components/BranchBadge';
import { CommitHash } from '@/components/CommitHash';
import { ListRowMenu } from '@/components/ListRowMenu';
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
import { rerunFailedJobs } from '@/data/github-actions/actions';
import { useActionJobLog, useActionJobs, useActionRuns } from '@/data/github-actions/hooks';
import { refreshActionRuns } from '@/data/github-actions/queries';
import { usePRDetail, usePRPolling } from '@/data/pull-requests/hooks';
import { fetchPRDetail } from '@/data/pull-requests/queries';
import { createAnsiConverter } from '@/lib/ansi-to-html';
import { sortChecks } from '@/lib/ci-checks';
import {
  actionRunMatchesText,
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
  runCommitUrl,
  runDurationMs,
} from '@/lib/github-actions';
import { listRowClassName, listRowTitleClassName } from '@/lib/list-row-styles';
import { elapsedMinutesLabel, shortTimeAgo } from '@/lib/thread-utils';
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
  // `undefined` follows the pane's branch; a picked branch, or `null` for every branch, stays.
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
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
          <PRNumberLink prNumber={prNumber} prUrl={prUrl} />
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
function PRNumberLink({ prNumber, prUrl }: { prNumber: number; prUrl?: string }) {
  if (!prUrl) {
    return (
      <span className="shrink-0 font-medium" data-testid="actions-pr-number">
        #{prNumber}
      </span>
    );
  }
  return (
    <a
      href={prUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="hover:text-foreground shrink-0 font-medium hover:underline"
      data-testid="actions-pr-number-link"
    >
      #{prNumber}
    </a>
  );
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
  const duration = runDurationMs(run);
  const meta = [`${run.name} #${run.run_number}`, run.event].filter(Boolean).join(' · ');
  const durationLabel = duration !== null ? formatActionDuration(duration) : null;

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

  return (
    <Collapsible open={open} onOpenChange={setOpen} data-testid={`actions-run-${run.id}`}>
      <div className={listRowClassName}>
        <div className="flex min-w-0 flex-1 items-start gap-2">
          {/* The icon and title expand the run; the meta line below holds links. */}
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex min-w-0 shrink-0 items-start pt-1"
              aria-label={run.display_title}
              data-testid={`actions-run-toggle-${run.id}`}
            >
              <CheckIcon check={run} />
            </button>
          </CollapsibleTrigger>
          <span className="flex min-w-0 flex-1 flex-col">
            <WithTooltip label={run.display_title}>
              <CollapsibleTrigger asChild>
                <button
                  type="button"
                  className={cn(listRowTitleClassName, 'truncate text-left')}
                  tabIndex={-1}
                  data-testid={`actions-run-title-${run.id}`}
                >
                  {run.display_title}
                </button>
              </CollapsibleTrigger>
            </WithTooltip>
            <RunMeta run={run} meta={meta} durationLabel={durationLabel} />
          </span>
        </div>
        <ListRowMenu
          testId={`actions-run-menu-${run.id}`}
          time={shortTimeAgo(run.created_at)}
          busy={rerunning}
        >
          {!readOnly && canRerunFailed(run) && (
            <DropdownMenuItem
              disabled={rerunning}
              onClick={() => void handleRerun()}
              data-testid={`actions-run-rerun-${run.id}`}
            >
              <RotateCcw />
              {t('review.actions.rerun', 'Re-run failed jobs')}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onClick={() => window.open(run.html_url, '_blank', 'noopener,noreferrer')}
            data-testid={`actions-run-open-${run.id}`}
          >
            <ExternalLink />
            {t('review.actions.openRun', 'Open run on GitHub')}
          </DropdownMenuItem>
        </ListRowMenu>
      </div>
      <CollapsibleContent>
        {open && <RunJobs projectId={projectId} run={run} visible={visible} />}
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * Under a run's title: workflow and trigger, who triggered it, its branch, its
 * commit (a link to the commit on GitHub) and how long it took.
 */
function RunMeta({
  run,
  meta,
  durationLabel,
}: {
  run: ActionRun;
  meta: string;
  durationLabel: string | null;
}) {
  const { t } = useTranslation();
  const commitUrl = runCommitUrl(run);
  return (
    <span className="text-muted-foreground flex min-w-0 items-center gap-1">
      <span className="shrink truncate">{meta}</span>
      {run.actor ? (
        <span className="flex min-w-0 shrink-[3]" data-testid={`actions-run-actor-${run.id}`}>
          <AuthorBadge
            name={run.actor.login}
            avatarUrl={run.actor.avatar_url}
            githubLogin={run.actor.login}
          />
        </span>
      ) : null}
      {run.head_branch ? (
        <BranchBadge branch={run.head_branch} size="xs" className="shrink-[2]" />
      ) : null}
      {commitUrl ? (
        <a
          href={commitUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={t('review.actions.openCommit', 'Open commit on GitHub')}
          className="hover:text-foreground shrink-0 hover:underline"
          data-testid={`actions-run-commit-${run.id}`}
        >
          <CommitHash hash={run.head_sha} />
        </a>
      ) : (
        <CommitHash hash={run.head_sha} />
      )}
      {durationLabel ? <span className="shrink-0">· {durationLabel}</span> : null}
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
        className="text-muted-foreground px-9 pb-2 text-xs"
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

function JobRow({ projectId, job }: { projectId: string; job: ActionJob }) {
  const { t } = useTranslation();
  const [showLog, setShowLog] = useState(false);
  const failed = isFailed(job);
  const duration = jobDurationMs(job);
  const failedSteps = failed ? job.steps.filter(isFailed) : [];

  return (
    <div className="flex flex-col text-xs" data-testid={`actions-job-${job.id}`}>
      <div className="flex items-center gap-2 py-1 pr-3 pl-9">
        <CheckIcon check={job} />
        <span className="truncate">{job.name}</span>
        {duration !== null && (
          <span className="text-muted-foreground shrink-0 tabular-nums">
            {formatActionDuration(duration)}
          </span>
        )}
        <div className="min-w-0 flex-1" />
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
      {failedSteps.map((step) => (
        <div
          key={step.number}
          className="text-muted-foreground flex items-center gap-2 py-0.5 pr-3 pl-14"
          data-testid={`actions-job-${job.id}-failed-step-${step.number}`}
        >
          <CheckIcon check={step} />
          <span className="truncate">{step.name}</span>
        </div>
      ))}
      {showLog && <JobLog projectId={projectId} jobId={job.id} />}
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
      <div className="text-muted-foreground py-1 pr-3 pl-14">
        {error ?? (loading ? t('review.actions.loadingLog', 'Loading log…') : null)}
      </div>
    );
  }
  return (
    <div className="py-1 pr-3 pl-9">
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
