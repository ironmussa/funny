import type { FileDiffSummary, GitStatusInfo } from '@funny/shared';
import {
  AlertTriangle,
  ExternalLink,
  GitCommit,
  GitMerge,
  GitPullRequest,
  Loader2,
  PenLine,
  Sparkles,
  Upload,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { ProjectGitStatus } from '@/data/git-status/keys';
import type { CommitAction } from '@/hooks/use-commit-workflow';
import { cn } from '@/lib/utils';
import { editorLabels, useSettingsStore } from '@/stores/settings-store';

export interface CommitDraftPanelProps {
  // Visibility gates
  summaries: FileDiffSummary[];
  commitInProgress: boolean;

  // Commit draft (title + body + AI generate)
  commitTitle: string;
  commitBody: string;
  setCommitTitle: (v: string) => void;
  setCommitBody: (v: string) => void;
  generatingMsg: boolean;
  handleGenerateCommitMsg: () => void;

  // Action selector
  selectedAction: CommitAction;
  setSelectedAction: (a: CommitAction) => void;
  actionInProgress: string | null;
  isOnDifferentBranch: boolean;
  gitStatus: GitStatusInfo | ProjectGitStatus | undefined;

  // Submission
  canCommit: boolean;
  handleCommitAction: () => void;

  // Agent gate
  isAgentRunning: boolean | undefined;
  effectiveThreadId: string | undefined;

  // Rebase conflict
  hasRebaseConflict: boolean;
  baseBranch: string | undefined;
  isWorktree: boolean | undefined;
  handleOpenInEditorConflict: () => void;
  handleAskAgentResolve: () => void;
  /** A steer sharee viewing the pane read-only (thread-sharing-steer): commit is
   *  owner-only, so the whole draft panel is hidden. */
  readOnly?: boolean;
}

/**
 * The commit draft of the Changes tab (title + body + action selector + submit), opened from a
 * button in the Changes toolbar as a centered dialog so it does not take room under the file list: the
 * agent commits most of the time. Hidden while there is nothing to commit and for a read-only
 * (steer-sharee) viewer, since committing is owner-only.
 */
export function CommitDraftDialog(props: CommitDraftPanelProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  if (props.readOnly || props.summaries.length === 0) return null;
  const busy = !!props.actionInProgress;
  const agentRunning = !!props.isAgentRunning;
  const submit = () => {
    setOpen(false);
    props.handleCommitAction();
  };

  return (
    <>
      <CommitOpenButton onOpen={() => setOpen(true)} commitInProgress={props.commitInProgress} />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg" data-testid="review-commit-dialog">
          <DialogHeader>
            <DialogTitle>{t('review.commit', 'Commit')}</DialogTitle>
            <DialogDescription>
              {t('review.toolbarCount.files', { count: props.summaries.length })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <CommitMessageFields
              commitTitle={props.commitTitle}
              commitBody={props.commitBody}
              setCommitTitle={props.setCommitTitle}
              setCommitBody={props.setCommitBody}
              generatingMsg={props.generatingMsg}
              handleGenerateCommitMsg={props.handleGenerateCommitMsg}
              busy={busy}
              hasChanges
            />
            <CommitActionPicker
              selectedAction={props.selectedAction}
              setSelectedAction={props.setSelectedAction}
              isOnDifferentBranch={props.isOnDifferentBranch}
              hasPR={!!props.gitStatus?.prNumber}
              disabled={busy || (agentRunning && !props.effectiveThreadId)}
              isAgentRunning={agentRunning}
            />
            <CommitSubmit
              onSubmit={submit}
              canCommit={props.canCommit}
              busy={busy}
              isAgentRunning={agentRunning}
            />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The toolbar button that opens the commit dialog (a spinner while a commit runs). */
function CommitOpenButton({
  onOpen,
  commitInProgress,
}: {
  onOpen: () => void;
  commitInProgress: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="muted"
          size="icon-sm"
          onClick={onOpen}
          disabled={commitInProgress}
          data-testid="review-commit-open"
          aria-label={t('review.commit', 'Commit')}
        >
          {commitInProgress ? (
            <Loader2 className="icon-base animate-spin" />
          ) : (
            <GitCommit className="icon-base" />
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">{t('review.commit', 'Commit')}</TooltipContent>
    </Tooltip>
  );
}

/** The commit title and body, with the button that generates them. */
function CommitMessageFields({
  commitTitle,
  commitBody,
  setCommitTitle,
  setCommitBody,
  generatingMsg,
  handleGenerateCommitMsg,
  busy,
  hasChanges,
}: {
  commitTitle: string;
  commitBody: string;
  setCommitTitle: (v: string) => void;
  setCommitBody: (v: string) => void;
  generatingMsg: boolean;
  handleGenerateCommitMsg: () => void;
  busy: boolean;
  hasChanges: boolean;
}) {
  const { t } = useTranslation();
  const disabled = busy || generatingMsg;
  return (
    <>
      <Input
        size="form-xs"
        type="text"
        placeholder={t('review.commitTitle')}
        aria-label={t('review.commitTitle', 'Commit title')}
        data-testid="review-commit-title"
        value={commitTitle}
        onChange={(e) => setCommitTitle(e.target.value)}
        disabled={disabled}
      />
      <div className="border-input bg-background focus-within:border-ring focus-within:ring-ring/50 rounded-md border focus-within:ring-1">
        <textarea
          className="placeholder:text-muted-foreground w-full resize-none bg-transparent px-2 py-1.5 text-xs focus-visible:outline-hidden"
          rows={7}
          aria-label={t('review.commitBody', 'Commit body')}
          data-testid="review-commit-body"
          placeholder={t('review.commitBody')}
          value={commitBody}
          onChange={(e) => setCommitBody(e.target.value)}
          disabled={disabled}
        />
        <div className="flex items-center px-1.5 py-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={handleGenerateCommitMsg}
                disabled={!hasChanges || disabled}
                data-testid="review-generate-commit-msg"
              >
                <Sparkles className={cn('icon-2xs', generatingMsg && 'animate-pulse')} />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">
              {generatingMsg ? t('review.generatingCommitMsg') : t('review.generateCommitMsg')}
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
    </>
  );
}

function commitActionGridCols(isOnDifferentBranch: boolean, hasPR: boolean): string {
  if (!isOnDifferentBranch) return 'grid-cols-3';
  return hasPR ? 'grid-cols-4' : 'grid-cols-5';
}

/** What the commit does: commit, amend, push, and on a branch create a PR or merge. */
function CommitActionPicker({
  selectedAction,
  setSelectedAction,
  isOnDifferentBranch,
  hasPR,
  disabled,
  isAgentRunning,
}: {
  selectedAction: CommitAction;
  setSelectedAction: (a: CommitAction) => void;
  isOnDifferentBranch: boolean;
  hasPR: boolean;
  disabled: boolean;
  isAgentRunning: boolean;
}) {
  const { t } = useTranslation();
  const actions = [
    {
      value: 'commit' as const,
      icon: GitCommit,
      label: t('review.commit', 'Commit'),
      testId: 'review-action-commit',
    },
    {
      value: 'amend' as const,
      icon: PenLine,
      label: t('review.amend', 'Amend'),
      testId: 'review-action-amend',
    },
    {
      value: 'commit-push' as const,
      icon: Upload,
      label: t('review.commitAndPush', 'Commit & Push'),
      testId: 'review-action-commit-push',
    },
    ...(!hasPR && isOnDifferentBranch
      ? [
          {
            value: 'commit-pr' as const,
            icon: GitPullRequest,
            label: t('review.commitAndCreatePR', 'Commit & Create PR'),
            testId: 'review-action-commit-pr',
          },
        ]
      : []),
    ...(isOnDifferentBranch
      ? [
          {
            value: 'commit-merge' as const,
            icon: GitMerge,
            label: t('review.commitAndMerge', 'Commit & Merge'),
            testId: 'review-action-commit-merge',
          },
        ]
      : []),
  ];
  return (
    <div className={cn('grid gap-1 mt-2', commitActionGridCols(isOnDifferentBranch, hasPR))}>
      {actions.map(({ value, icon: ActionIcon, label, testId }) => (
        <Tooltip key={value}>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => setSelectedAction(value)}
              disabled={disabled}
              data-testid={testId}
              className={cn(
                'flex flex-col items-center gap-1 rounded-md border p-2 text-center transition-all',
                'hover:bg-accent/50 disabled:opacity-50 disabled:cursor-not-allowed',
                selectedAction === value
                  ? 'border-primary bg-primary/5 text-foreground'
                  : 'border-border text-muted-foreground',
              )}
            >
              <ActionIcon className={cn('icon-base', selectedAction === value && 'text-primary')} />
              <span className="text-xs leading-tight font-medium">{label}</span>
            </button>
          </TooltipTrigger>
          {isAgentRunning && (
            <TooltipContent side="top">{t('review.agentRunningTooltip')}</TooltipContent>
          )}
        </Tooltip>
      ))}
    </div>
  );
}

/** Runs the chosen commit action. */
function CommitSubmit({
  onSubmit,
  canCommit,
  busy,
  isAgentRunning,
}: {
  onSubmit: () => void;
  canCommit: boolean;
  busy: boolean;
  isAgentRunning: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex gap-1.5">
      <Tooltip>
        <TooltipTrigger asChild>
          <div className="flex-1">
            <Button
              className="w-full"
              size="sm"
              onClick={onSubmit}
              disabled={!canCommit}
              data-testid="review-commit-execute"
            >
              {busy ? <Loader2 className="icon-sm mr-1.5 animate-spin" /> : null}
              {t('review.continue', 'Continue')}
            </Button>
          </div>
        </TooltipTrigger>
        {isAgentRunning && (
          <TooltipContent side="top">{t('review.agentRunningTooltip')}</TooltipContent>
        )}
      </Tooltip>
    </div>
  );
}

/** Bottom of the Changes tab: shown when a merge/rebase failed with conflicts. */
export function RebaseConflictBanner({
  hasRebaseConflict,
  baseBranch,
  isWorktree,
  handleOpenInEditorConflict,
  handleAskAgentResolve,
  readOnly,
}: CommitDraftPanelProps) {
  const { t } = useTranslation();
  const defaultEditor = useSettingsStore((s) => s.defaultEditor);

  if (readOnly) return null;

  return (
    <>
      {/* Rebase conflict resolution — shown when merge/rebase failed with conflicts */}
      {hasRebaseConflict && (
        <div className="border-sidebar-border shrink-0 space-y-2 border-t p-3">
          <div className="text-destructive flex items-center gap-2 text-xs">
            <AlertTriangle className="icon-sm" />
            <span>{t('review.mergeConflict', { target: baseBranch || 'main' })}</span>
          </div>
          {isWorktree && (
            <Button
              className="w-full"
              size="sm"
              variant="outline"
              onClick={handleOpenInEditorConflict}
            >
              <ExternalLink className="icon-sm mr-1.5" />
              {t('review.openInEditor', {
                editor: editorLabels[defaultEditor],
              })}
            </Button>
          )}
          <Button className="w-full" size="sm" onClick={handleAskAgentResolve}>
            <Sparkles className="icon-sm mr-1.5" />
            {t('review.askAgentResolve')}
          </Button>
        </div>
      )}
    </>
  );
}
