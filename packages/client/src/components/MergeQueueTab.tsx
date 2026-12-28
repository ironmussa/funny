import type { MergeQueueEntry } from '@funny/shared';
import { ChevronRight, ExternalLink, ListOrdered, LogOut } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { AuthorBadge } from '@/components/AuthorBadge';
import { BranchBadge } from '@/components/BranchBadge';
import { CommitHash } from '@/components/CommitHash';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ListRowMenu } from '@/components/ListRowMenu';
import { PRBadge } from '@/components/PRBadge';
import { CheckIcon } from '@/components/PRSummaryCard';
import { RefText } from '@/components/RefText';
import {
  TabSearchRow,
  TabToolbar,
  TabToolbarExternalLink,
  TabToolbarRefresh,
  TabToolbarSpacer,
  tabCountLabel,
} from '@/components/review-pane/TabToolbar';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { LabelBadge } from '@/components/ui/label-badge';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger, WithTooltip } from '@/components/ui/tooltip';
import { dequeuePullRequest } from '@/data/merge-queue/actions';
import { useMergeQueue } from '@/data/merge-queue/hooks';
import { refreshMergeQueue } from '@/data/merge-queue/queries';
import { listRowClassName, listRowTitleClassName } from '@/lib/list-row-styles';
import { fieldsMatchText } from '@/lib/list-text-match';
import {
  ENTRY_STATE_LABELS,
  ENTRY_STATE_TONES,
  checkCounts,
  etaLabel,
  queueCheckIcon,
  rollupIcon,
} from '@/lib/merge-queue';
import { shortTimeAgo } from '@/lib/thread-utils';
import { cn } from '@/lib/utils';
import { whilePending } from '@/lib/while-pending';

/**
 * The workbench's Merge queue tool: the GitHub merge queue of the repository's
 * default branch, in merge order. Each entry shows its pull request, state,
 * the checks of the commit the queue tests and GitHub's estimated time to
 * merge; a member can take a pull request out of the queue.
 */

interface MergeQueueTabProps {
  projectId: string;
  visible: boolean;
  /** A steer sharee sees the queue but cannot dequeue. */
  readOnly?: boolean;
}

/** The default branch's queue; the route takes a branch, the tool does not offer one yet. */
const DEFAULT_BRANCH = null;

export function MergeQueueTab({ projectId, visible, readOnly = false }: MergeQueueTabProps) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const { queue, loading, error, rateLimited } = useMergeQueue(
    projectId || undefined,
    DEFAULT_BRANCH,
    visible,
  );

  if (!projectId) {
    return (
      <EmptyState
        icon={ListOrdered}
        title={t('review.mergeQueue.noProject', 'Select a project to view its merge queue')}
      />
    );
  }

  const all = queue?.entries ?? [];
  const entries = all.filter((entry) =>
    fieldsMatchText(
      [entry.pr.title, `#${entry.pr.number}`, entry.pr.author?.login, entry.pr.headRefName],
      search,
      caseSensitive,
    ),
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="merge-queue-tab">
      <TabToolbar data-testid="merge-queue-toolbar">
        <TabToolbarRefresh
          loading={loading}
          onRefresh={() => refreshMergeQueue(projectId, DEFAULT_BRANCH)}
          data-testid="merge-queue-refresh"
        />
        {queue?.branch ? <BranchBadge branch={queue.branch} size="xs" /> : null}
        <TabToolbarSpacer />
        {rateLimited && <RateLimitedNotice />}
      </TabToolbar>

      <TabSearchRow
        trailing={
          queue?.url ? (
            <TabToolbarExternalLink
              href={queue.url}
              label={t('review.mergeQueue.openOnGithub', 'Open the merge queue on GitHub')}
              data-testid="merge-queue-open-github"
            />
          ) : null
        }
        query={search}
        onQueryChange={setSearch}
        caseSensitive={caseSensitive}
        onCaseSensitiveChange={setCaseSensitive}
        placeholder={t('review.mergeQueue.searchPlaceholder', 'Search the queue…')}
        totalMatches={entries.length}
        resultLabel={tabCountLabel(entries.length, all.length, (count) =>
          t('review.mergeQueue.count', { count, defaultValue: '{{count}} queued' }),
        )}
        onClose={search ? () => setSearch('') : undefined}
        testIdPrefix="merge-queue-search"
      />

      <EntryList
        projectId={projectId}
        entries={entries}
        loaded={queue !== undefined}
        enabled={queue?.enabled ?? true}
        filtered={search.trim() !== ''}
        loading={loading}
        error={error}
        readOnly={readOnly}
      />
    </div>
  );
}

function EntryList({
  projectId,
  entries,
  loaded,
  enabled,
  filtered,
  loading,
  error,
  readOnly,
}: {
  projectId: string;
  entries: MergeQueueEntry[];
  loaded: boolean;
  /** The branch uses a merge queue. */
  enabled: boolean;
  filtered: boolean;
  loading: boolean;
  error: string | null;
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  if (!loaded && loading) {
    return (
      <LoadingState
        testId="merge-queue-loading"
        label={t('review.mergeQueue.loading', 'Loading the merge queue…')}
      />
    );
  }
  if (!loaded && error) {
    return (
      <EmptyState
        icon={ListOrdered}
        title={t('review.mergeQueue.loadFailed', 'Could not load the merge queue')}
        description={error}
      />
    );
  }
  if (!enabled) {
    return (
      <EmptyState
        icon={ListOrdered}
        title={t('review.mergeQueue.disabled', 'This branch does not use a merge queue')}
        description={t(
          'review.mergeQueue.disabledHint',
          'Turn on "Require merge queue" in a ruleset of the branch on GitHub.',
        )}
      />
    );
  }
  if (entries.length === 0) {
    return (
      <EmptyState
        icon={ListOrdered}
        title={
          filtered
            ? t('review.mergeQueue.noMatches', 'No pull request in the queue matches')
            : t('review.mergeQueue.empty', 'The merge queue is empty')
        }
      />
    );
  }
  return (
    <ScrollArea className="flex min-h-0 flex-1 flex-col">
      <div
        className="divide-sidebar-border flex flex-col divide-y"
        data-testid="merge-queue-entries"
      >
        {entries.map((entry) => (
          <EntryRow key={entry.pr.number} projectId={projectId} entry={entry} readOnly={readOnly} />
        ))}
      </div>
    </ScrollArea>
  );
}

function EntryRow({
  projectId,
  entry,
  readOnly,
}: {
  projectId: string;
  entry: MergeQueueEntry;
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [dequeuing, setDequeuing] = useState(false);
  const number = entry.pr.number;
  const state = ENTRY_STATE_LABELS[entry.state];
  const eta = etaLabel(entry.estimatedSecondsToMerge);

  const handleDequeue = async () => {
    await whilePending(setDequeuing, async () => {
      try {
        await dequeuePullRequest(projectId, number, DEFAULT_BRANCH);
        toast.success(
          t('review.mergeQueue.dequeued', 'Removed #{{number}} from the queue', { number }),
        );
        setConfirming(false);
      } catch (error) {
        toast.error(
          t('review.mergeQueue.dequeueFailed', 'Could not remove it: {{message}}', {
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    });
  };

  return (
    <Collapsible open={open} onOpenChange={setOpen} data-testid={`merge-queue-entry-${number}`}>
      <div className={listRowClassName}>
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <span
            className="text-muted-foreground w-5 shrink-0 pt-0.5 text-right tabular-nums"
            data-testid={`merge-queue-position-${number}`}
          >
            {entry.position}
          </span>
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex shrink-0 items-start gap-1 pt-1"
              aria-label={t('review.mergeQueue.toggleChecks', 'Show checks')}
              data-testid={`merge-queue-toggle-${number}`}
            >
              <ChevronRight
                className={cn(
                  'icon-sm text-muted-foreground shrink-0 transition-transform',
                  open && 'rotate-90',
                )}
              />
              <CheckIcon check={rollupIcon(entry.checksState)} />
            </button>
          </CollapsibleTrigger>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            {/* The number as the PR chip (a click opens the PR in funny), then the title, up to two lines. */}
            <span className="flex min-w-0 items-start gap-1.5">
              <PRBadge
                prNumber={number}
                prUrl={entry.pr.url}
                projectId={projectId}
                className="mt-0.5 shrink-0"
                data-testid={`merge-queue-pr-number-${number}`}
              />
              <WithTooltip label={entry.pr.title}>
                <a
                  href={entry.pr.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={cn(
                    listRowTitleClassName,
                    'line-clamp-2 min-w-0 flex-1 text-sm font-normal break-words hover:underline',
                  )}
                  data-testid={`merge-queue-pr-link-${number}`}
                >
                  {entry.pr.title}
                </a>
              </WithTooltip>
            </span>
            <span className="text-muted-foreground flex min-w-0 items-center gap-1">
              <LabelBadge
                tone={ENTRY_STATE_TONES[entry.state]}
                className="shrink-0"
                data-testid={`merge-queue-state-${number}`}
              >
                {t(state.key, state.fallback)}
              </LabelBadge>
              {entry.pr.author ? (
                <span className="flex min-w-0 shrink-[3]">
                  <AuthorBadge
                    name={entry.pr.author.login}
                    avatarUrl={entry.pr.author.avatar_url}
                    githubLogin={entry.pr.author.login}
                  />
                </span>
              ) : null}
              <BranchBadge branch={entry.pr.headRefName} size="xs" className="shrink-[2]" />
              <ChecksSummary entry={entry} />
              {eta ? (
                <span className="shrink-0" data-testid={`merge-queue-eta-${number}`}>
                  · {t('review.mergeQueue.eta', { eta, defaultValue: 'merges in {{eta}}' })}
                </span>
              ) : null}
            </span>
          </span>
        </div>
        <ListRowMenu
          testId={`merge-queue-menu-${number}`}
          time={shortTimeAgo(entry.enqueuedAt)}
          busy={dequeuing}
        >
          <DropdownMenuItem
            onClick={() => window.open(entry.pr.url, '_blank', 'noopener,noreferrer')}
            data-testid={`merge-queue-open-pr-${number}`}
          >
            <ExternalLink />
            {t('review.mergeQueue.openPr', 'Open PR on GitHub')}
          </DropdownMenuItem>
          {!readOnly && (
            <DropdownMenuItem
              variant="destructive"
              disabled={dequeuing}
              onClick={() => setConfirming(true)}
              data-testid={`merge-queue-dequeue-${number}`}
            >
              <LogOut />
              {t('review.mergeQueue.dequeue', 'Remove from queue')}
            </DropdownMenuItem>
          )}
        </ListRowMenu>
      </div>
      <CollapsibleContent>{open && <EntryChecks entry={entry} />}</CollapsibleContent>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={
          <RefText
            text={t('review.mergeQueue.dequeueTitle', 'Remove #{{number}} from the merge queue?', {
              number,
            })}
            refs={[
              { text: `#${number}`, chip: <PRBadge prNumber={number} prUrl={entry.pr.url} /> },
            ]}
          />
        }
        description={t(
          'review.mergeQueue.dequeueDescription',
          'The pull request stays open. The entries behind it are tested again without it.',
        )}
        confirmLabel={t('review.mergeQueue.dequeue', 'Remove from queue')}
        loading={dequeuing}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void handleDequeue()}
      />
    </Collapsible>
  );
}

function ChecksSummary({ entry }: { entry: MergeQueueEntry }) {
  const { t } = useTranslation();
  if (entry.checks.length === 0) return null;
  const { passed, failed, pending } = checkCounts(entry.checks);
  return (
    <span className="shrink-0" data-testid={`merge-queue-checks-${entry.pr.number}`}>
      ·{' '}
      {t('review.ci.passedCount', '{{passed}}/{{total}} passed', {
        passed,
        total: entry.checks.length,
      })}
      {failed > 0 && (
        <span className="text-status-error ml-1">
          {t('review.ci.failedCount', '{{count}} failed', { count: failed })}
        </span>
      )}
      {pending > 0 && (
        <span className="text-status-pending ml-1">
          {t('review.ci.pendingCount', '{{count}} pending', { count: pending })}
        </span>
      )}
    </span>
  );
}

function EntryChecks({ entry }: { entry: MergeQueueEntry }) {
  const { t } = useTranslation();
  return (
    <div
      className="flex flex-col pb-2 text-xs"
      data-testid={`merge-queue-checks-list-${entry.pr.number}`}
    >
      {entry.headSha ? (
        <div className="text-muted-foreground flex items-center gap-1 py-1 pr-3 pl-14">
          {t('review.mergeQueue.testedCommit', 'Tested commit')}
          <CommitHash hash={entry.headSha} />
        </div>
      ) : null}
      {entry.checks.length === 0 ? (
        <div className="text-muted-foreground py-1 pr-3 pl-14">
          {t('review.mergeQueue.noChecks', 'No checks reported yet')}
        </div>
      ) : (
        entry.checks.map((check, i) => (
          <div
            key={`${check.name}-${i}`}
            className="flex items-center gap-2 py-1 pr-3 pl-14"
            data-testid={`merge-queue-check-${entry.pr.number}-${i}`}
          >
            <CheckIcon check={queueCheckIcon(check)} />
            <span className="truncate">{check.name}</span>
            <div className="min-w-0 flex-1" />
            {check.url && (
              <a
                href={check.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t('review.mergeQueue.openCheck', 'Open check on GitHub')}
                className="text-muted-foreground hover:text-foreground shrink-0"
                data-testid={`merge-queue-check-link-${entry.pr.number}-${i}`}
              >
                <ExternalLink className="size-3" />
              </a>
            )}
          </div>
        ))
      )}
    </div>
  );
}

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
