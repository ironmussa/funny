import type { FileDiffSummary, GitStatusInfo } from '@funny/shared';
import {
  Archive,
  EyeOff,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  Minus,
  Plus,
  RefreshCw,
  Undo2,
  Upload,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { PullFetchButtons } from '@/components/pull-fetch-buttons';
import { PushButton } from '@/components/push-button';
import { ToolbarCount } from '@/components/review-pane/ToolbarCount';
import { Button } from '@/components/ui/button';
import { CountBadge } from '@/components/ui/count-badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { ProjectGitStatus } from '@/data/git-status/keys';
import { cn } from '@/lib/utils';

interface ChangesToolbarProps {
  // Refresh
  refresh: () => Promise<void> | void;
  loading: boolean;

  // Pull / fetch / push / publish
  handlePull: () => void;
  handleFetchOrigin: () => void;
  pullInProgress: boolean;
  fetchInProgress: boolean;
  handlePushOnly: () => void;
  pushInProgress: boolean;
  remoteUrl: string | null | undefined;
  setPublishDialogOpen: (open: boolean) => void;
  unpushedCommitCount: number;

  // Merge / PR
  threadBranch: string | undefined;
  baseBranch: string | undefined;
  isOnDifferentBranch: boolean;
  openMergeDialog: () => void;
  mergeInProgress: boolean;
  setPrDialog: (d: { title: string; body: string } | null) => void;

  // Selection ops
  summaries: FileDiffSummary[];
  checkedFiles: Set<string>;
  handleStageSelected: () => void;
  handleUnstageAll: () => void;
  handleStashSelected: () => void;
  handleDiscardAll: () => void;
  handleIgnoreFiles: () => void;
  actionInProgress: string | null;
  stashInProgress: boolean;

  // Git status (read-only) — thread mode is GitStatusInfo, project mode is ProjectGitStatus.
  gitStatus: GitStatusInfo | ProjectGitStatus | undefined;

  // Agent
  isAgentRunning: boolean | undefined;

  /** A steer sharee viewing read-only (thread-sharing-steer): every git WRITE is
   *  owner-only, so the toolbar collapses to just Refresh. */
  readOnly?: boolean;

  /** The commit popover's button, placed between pull and push. */
  commitSlot?: ReactNode;
}

/**
 * Toolbar of icon buttons sitting above the file list inside the Changes tab:
 * refresh, pull/fetch, push/publish, merge, create-PR, stage, unstage, stash,
 * discard, ignore.
 *
 * Extracted from ReviewPane.tsx as part of the god-file split — see
 * .claude/plans/reviewpane-split.md.
 */
function RefreshButton({ onRefresh, loading }: { onRefresh: () => void; loading: boolean }) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="muted" size="icon-sm" onClick={onRefresh} data-testid="review-refresh">
          <RefreshCw className={cn('icon-base', loading && 'animate-spin')} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">{t('review.refresh')}</TooltipContent>
    </Tooltip>
  );
}

type PublishOrPushProps = Pick<
  ChangesToolbarProps,
  'remoteUrl' | 'setPublishDialogOpen' | 'unpushedCommitCount' | 'handlePushOnly' | 'pushInProgress'
>;

function PublishOrPushButton({
  remoteUrl,
  setPublishDialogOpen,
  unpushedCommitCount,
  handlePushOnly,
  pushInProgress,
}: PublishOrPushProps) {
  const { t } = useTranslation();
  if (remoteUrl !== null) {
    return (
      <PushButton
        onPush={handlePushOnly}
        pushInProgress={pushInProgress}
        unpushedCommitCount={unpushedCommitCount}
        testIdPrefix="review"
      />
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="muted"
          size="icon-sm"
          onClick={() => setPublishDialogOpen(true)}
          className="relative"
          data-testid="review-publish-toolbar"
        >
          <Upload className="icon-base" />
          {unpushedCommitCount > 0 && <CountBadge count={unpushedCommitCount} />}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">
        {unpushedCommitCount > 0
          ? t('review.publishWithCommits', {
              count: unpushedCommitCount,
              defaultValue: `Publish repository (${unpushedCommitCount} commit(s) to push)`,
            })
          : t('review.publishRepo', 'Publish repository')}
      </TooltipContent>
    </Tooltip>
  );
}

type MergeButtonProps = Pick<
  ChangesToolbarProps,
  'openMergeDialog' | 'mergeInProgress' | 'baseBranch'
> & { hasChanges: boolean };

function MergeButton({
  openMergeDialog,
  mergeInProgress,
  baseBranch,
  hasChanges,
}: MergeButtonProps) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="muted"
          size="icon-sm"
          onClick={openMergeDialog}
          disabled={mergeInProgress || hasChanges}
          data-testid="review-merge-toolbar"
        >
          <GitMerge className={cn('icon-base', mergeInProgress && 'animate-pulse')} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">
        {hasChanges
          ? t('review.commitFirst', 'Commit changes before merging')
          : t('review.mergeIntoBranch', {
              target: baseBranch || 'base',
              defaultValue: `Merge into branch`,
            })}
      </TooltipContent>
    </Tooltip>
  );
}

type PullRequestButtonProps = Pick<
  ChangesToolbarProps,
  'gitStatus' | 'setPrDialog' | 'threadBranch' | 'baseBranch' | 'isAgentRunning'
>;

function PullRequestButton({
  gitStatus,
  setPrDialog,
  threadBranch,
  baseBranch,
  isAgentRunning,
}: PullRequestButtonProps) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {gitStatus?.prNumber ? (
          (() => {
            const prState = gitStatus.prState ?? 'OPEN';
            const PrIcon =
              // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
              prState === 'MERGED'
                ? GitMerge
                : prState === 'CLOSED'
                  ? GitPullRequestClosed
                  : GitPullRequest;
            const prIconColor =
              // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
              prState === 'MERGED'
                ? 'text-status-violet'
                : prState === 'CLOSED'
                  ? 'text-status-error'
                  : 'text-status-success';
            return (
              <Button
                variant="muted"
                size="icon-sm"
                onClick={() => window.open(gitStatus.prUrl, '_blank', 'noopener,noreferrer')}
                data-testid="review-view-pr-toolbar"
              >
                <PrIcon className={`icon-base ${prIconColor}`} />
              </Button>
            );
          })()
        ) : (
          <Button
            variant="muted"
            size="icon-sm"
            onClick={() => setPrDialog({ title: threadBranch || '', body: '' })}
            disabled={!!isAgentRunning}
            data-testid="review-create-pr-toolbar"
          >
            <GitPullRequest className="icon-base" />
          </Button>
        )}
      </TooltipTrigger>
      <TooltipContent side="top">
        {gitStatus?.prNumber
          ? t('review.viewPR', {
              number: gitStatus.prNumber,
              defaultValue: `View PR #${gitStatus.prNumber}`,
            })
          : isAgentRunning
            ? t('review.agentRunningTooltip')
            : t('review.createPRTooltip', {
                branch: threadBranch,
                target: baseBranch || 'base',
              })}
      </TooltipContent>
    </Tooltip>
  );
}

type SelectionActionsProps = Pick<
  ChangesToolbarProps,
  | 'summaries'
  | 'checkedFiles'
  | 'handleStageSelected'
  | 'handleUnstageAll'
  | 'handleStashSelected'
  | 'handleDiscardAll'
  | 'handleIgnoreFiles'
  | 'actionInProgress'
  | 'stashInProgress'
  | 'isAgentRunning'
>;

type TranslateFn = ReturnType<typeof useTranslation>['t'];

/** "Agent running" while the agent works, else the selected/all label. */
function selectionTooltip(
  t: TranslateFn,
  isAgentRunning: boolean | undefined,
  hasChecked: boolean,
  selected: [key: string, defaultValue: string],
  all: [key: string, defaultValue: string],
): string {
  if (isAgentRunning) return t('review.agentRunningTooltip');
  const [key, defaultValue] = hasChecked ? selected : all;
  return t(key, { defaultValue });
}

interface SelectionActionButtonProps {
  testId: string;
  onClick: () => void;
  disabled: boolean;
  icon: ReactNode;
  tooltip: ReactNode;
}

function SelectionActionButton({
  testId,
  onClick,
  disabled,
  icon,
  tooltip,
}: SelectionActionButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="muted"
          size="icon-sm"
          onClick={onClick}
          disabled={disabled}
          data-testid={testId}
        >
          {icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">{tooltip}</TooltipContent>
    </Tooltip>
  );
}

function StagingActions({
  summaries,
  checkedFiles,
  handleStageSelected,
  handleUnstageAll,
  actionInProgress,
  isAgentRunning,
}: SelectionActionsProps) {
  const { t } = useTranslation();
  const hasFiles = summaries.length > 0;
  const hasChecked = checkedFiles.size > 0;
  const busy = !!actionInProgress || !!isAgentRunning;
  return (
    <>
      {hasFiles && (
        <SelectionActionButton
          testId="review-stage-selected"
          onClick={handleStageSelected}
          disabled={busy}
          icon={<Plus className="icon-base" />}
          tooltip={selectionTooltip(
            t,
            isAgentRunning,
            hasChecked,
            ['review.stageSelected', 'Stage selected'],
            ['review.stageAll', 'Stage all'],
          )}
        />
      )}
      {summaries.some((f) => f.staged) && (
        <SelectionActionButton
          testId="review-unstage-selected"
          onClick={handleUnstageAll}
          disabled={busy}
          icon={<Minus className="icon-base" />}
          tooltip={selectionTooltip(
            t,
            isAgentRunning,
            hasChecked,
            ['review.unstageSelected', 'Unstage selected'],
            ['review.unstageAll', 'Unstage all'],
          )}
        />
      )}
    </>
  );
}

function FileActions({
  summaries,
  checkedFiles,
  handleStashSelected,
  handleDiscardAll,
  handleIgnoreFiles,
  actionInProgress,
  stashInProgress,
  isAgentRunning,
}: SelectionActionsProps) {
  const { t } = useTranslation();
  const hasFiles = summaries.length > 0;
  const hasChecked = checkedFiles.size > 0;
  const busy = !!actionInProgress || !!isAgentRunning;
  return (
    <>
      {hasFiles && (
        <SelectionActionButton
          testId="review-stash-selected"
          onClick={handleStashSelected}
          disabled={busy || stashInProgress}
          icon={<Archive className={cn('icon-base', stashInProgress && 'animate-pulse')} />}
          tooltip={selectionTooltip(
            t,
            isAgentRunning,
            hasChecked,
            ['review.stashSelected', 'Stash selected'],
            ['review.stashAll', 'Stash all'],
          )}
        />
      )}
      {hasFiles && (
        <SelectionActionButton
          testId="review-discard-all"
          onClick={handleDiscardAll}
          disabled={busy}
          icon={<Undo2 className="icon-base" />}
          tooltip={
            isAgentRunning ? t('review.agentRunningTooltip') : t('review.discard', 'Discard')
          }
        />
      )}
      {hasFiles && (
        <SelectionActionButton
          testId="review-ignore-files"
          onClick={handleIgnoreFiles}
          disabled={!!actionInProgress}
          icon={<EyeOff className="icon-base" />}
          tooltip={
            hasChecked ? `Add ${checkedFiles.size} file(s) to .gitignore` : 'Add all to .gitignore'
          }
        />
      )}
    </>
  );
}

function SelectionActions(props: SelectionActionsProps) {
  return (
    <>
      <StagingActions {...props} />
      <FileActions {...props} />
    </>
  );
}

export function ChangesToolbar({
  refresh,
  loading,
  handlePull,
  handleFetchOrigin,
  pullInProgress,
  fetchInProgress,
  handlePushOnly,
  pushInProgress,
  remoteUrl,
  setPublishDialogOpen,
  unpushedCommitCount,
  threadBranch,
  baseBranch,
  isOnDifferentBranch,
  openMergeDialog,
  mergeInProgress,
  setPrDialog,
  summaries,
  checkedFiles,
  handleStageSelected,
  handleUnstageAll,
  handleStashSelected,
  handleDiscardAll,
  handleIgnoreFiles,
  actionInProgress,
  stashInProgress,
  gitStatus,
  isAgentRunning,
  readOnly,
  commitSlot,
}: ChangesToolbarProps) {
  const { t } = useTranslation();

  // Read-only viewer (steer sharee): collapse to just Refresh — every other
  // control here is a git write, which is owner-only server-side.
  if (readOnly) {
    return (
      <div className="border-sidebar-border flex items-center gap-1 overflow-x-auto border-b px-2 py-1">
        <RefreshButton onRefresh={refresh} loading={loading} />
        <ToolbarCount
          label={t('review.toolbarCount.files', { count: summaries.length })}
          testId="review-count"
        />
      </div>
    );
  }

  return (
    <div className="border-sidebar-border flex items-center gap-1 overflow-x-auto border-b px-2 py-1">
      <RefreshButton onRefresh={refresh} loading={loading} />
      <PullFetchButtons
        onPull={handlePull}
        onFetch={handleFetchOrigin}
        pullInProgress={pullInProgress}
        fetchInProgress={fetchInProgress}
        unpulledCommitCount={gitStatus?.unpulledCommitCount ?? 0}
        testIdPrefix="review"
      />
      {commitSlot}
      <PublishOrPushButton
        remoteUrl={remoteUrl}
        setPublishDialogOpen={setPublishDialogOpen}
        unpushedCommitCount={unpushedCommitCount}
        handlePushOnly={handlePushOnly}
        pushInProgress={pushInProgress}
      />
      {!!threadBranch && (
        <MergeButton
          openMergeDialog={openMergeDialog}
          mergeInProgress={mergeInProgress}
          baseBranch={baseBranch}
          hasChanges={summaries.length > 0}
        />
      )}
      {isOnDifferentBranch && (
        <PullRequestButton
          gitStatus={gitStatus}
          setPrDialog={setPrDialog}
          threadBranch={threadBranch}
          baseBranch={baseBranch}
          isAgentRunning={isAgentRunning}
        />
      )}
      <SelectionActions
        summaries={summaries}
        checkedFiles={checkedFiles}
        handleStageSelected={handleStageSelected}
        handleUnstageAll={handleUnstageAll}
        handleStashSelected={handleStashSelected}
        handleDiscardAll={handleDiscardAll}
        handleIgnoreFiles={handleIgnoreFiles}
        actionInProgress={actionInProgress}
        stashInProgress={stashInProgress}
        isAgentRunning={isAgentRunning}
      />
      <ToolbarCount
        label={t('review.toolbarCount.files', { count: summaries.length })}
        testId="review-count"
      />
    </div>
  );
}
