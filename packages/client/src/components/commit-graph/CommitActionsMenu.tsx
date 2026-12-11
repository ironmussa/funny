import {
  Cherry,
  Copy,
  ExternalLink,
  GitBranch,
  GitBranchPlus,
  Hash,
  History,
  MoreVertical,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CreateBranchDialog } from '@/components/commit-graph/CreateBranchDialog';
import { CommitActionConfirm } from '@/components/CommitActionConfirm';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { toast } from '@/components/ui/toast';
import { useCommitActions } from '@/hooks/use-commit-actions';
import type { GitRebaseReflogEventDTO } from '@/lib/api/git';
import { listRowActionClassName } from '@/lib/list-row-styles';
import { rebaseEventScopeLabel } from '@/lib/rebase-events';
import { cn } from '@/lib/utils';

interface Props {
  hash: string;
  shortHash: string;
  /** Resolved GitHub commit URL, or null when the repo has no GitHub remote. */
  githubUrl: string | null;
  effectiveThreadId?: string;
  projectModeId: string | null;
  /** The commit is the tip of `refs/stash` (stash@{0}): offers "Discard stash". */
  isStashTip?: boolean;
  rebaseEvents?: GitRebaseReflogEventDTO[];
  onSelectRebaseEvent?: (event: GitRebaseReflogEventDTO) => void;
  /** Reload the graph log after a mutating action. */
  onAfterAction: () => void;
  /**
   * Notified when the dropdown opens/closes — lets a parent swap cell (e.g.
   * {@link HoverTimeMenu}) keep the trigger pinned while the menu is open.
   */
  onOpenChange?: (open: boolean) => void;
  /**
   * Overrides the trigger button classes. Defaults to the standalone
   * hover-reveal styling; pass neutral classes when the parent (a swap cell)
   * already owns the show-on-hover behavior.
   */
  triggerClassName?: string;
  /** Trigger button variant: `muted-strong` for a trigger that hovers to the foreground color. */
  triggerVariant?: 'muted' | 'muted-strong';
}

const NO_REBASE_EVENTS: GitRebaseReflogEventDTO[] = [];

type CommitActions = ReturnType<typeof useCommitActions>;

/** Copies a hash to the clipboard and says so in a toast. */
function useCopyHash(shortHash: string) {
  const { t } = useTranslation();
  return (value: string) =>
    void navigator.clipboard.writeText(value).then(
      () =>
        toast.success(
          t('history.hashCopied', {
            hash: shortHash,
            defaultValue: `Copied ${shortHash}`,
          }),
        ),
      () => toast.error(t('history.hashCopyFailed', 'Failed to copy hash')),
    );
}

/** The items that need no git context: copy the SHA, open the commit on GitHub. */
function CommitInfoItems({
  hash,
  shortHash,
  githubUrl,
}: Pick<Props, 'hash' | 'shortHash' | 'githubUrl'>) {
  const { t } = useTranslation();
  const copy = useCopyHash(shortHash);
  return (
    <>
      <DropdownMenuItem
        onClick={() => copy(hash)}
        data-testid={`graph-commit-menu-copy-sha-${shortHash}`}
      >
        <Hash className="icon-sm" />
        {t('graph.copySha', 'Copy commit SHA')}
      </DropdownMenuItem>
      <DropdownMenuItem
        onClick={() => copy(shortHash)}
        data-testid={`graph-commit-menu-copy-short-${shortHash}`}
      >
        <Copy className="icon-sm" />
        {t('graph.copyShortSha', 'Copy short SHA')}
      </DropdownMenuItem>
      {githubUrl && (
        <DropdownMenuItem
          onClick={() => window.open(githubUrl, '_blank', 'noopener,noreferrer')}
          data-testid={`graph-commit-menu-github-${shortHash}`}
        >
          <ExternalLink className="icon-sm" />
          {t('history.viewOnGithub', 'View on GitHub')}
        </DropdownMenuItem>
      )}
    </>
  );
}

/** The actions on the commit itself: create branch, cherry-pick, checkout, revert, discard stash, reset. */
function CommitGitItems({
  hash,
  shortHash,
  isStashTip,
  request,
  onCreateBranch,
}: {
  hash: string;
  shortHash: string;
  isStashTip: boolean;
  request: CommitActions['request'];
  onCreateBranch: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        onClick={onCreateBranch}
        data-testid={`graph-commit-menu-create-branch-${shortHash}`}
      >
        <GitBranchPlus className="icon-sm" />
        {t('graph.createBranchHere', 'Create branch from here')}
      </DropdownMenuItem>
      <DropdownMenuItem
        onClick={() => request('cherry-pick', hash)}
        data-testid={`graph-commit-menu-cherry-pick-${shortHash}`}
      >
        <Cherry className="icon-sm" />
        {t('graph.cherryPick', 'Cherry-pick onto current branch')}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        onClick={() => request('checkout', hash)}
        data-testid={`graph-commit-menu-checkout-${shortHash}`}
      >
        <GitBranch className="icon-sm" />
        {t('history.checkout', 'Checkout')}
      </DropdownMenuItem>
      <DropdownMenuItem
        onClick={() => request('revert', hash)}
        data-testid={`graph-commit-menu-revert-${shortHash}`}
      >
        <RotateCcw className="icon-sm" />
        {t('history.revert', 'Revert')}
      </DropdownMenuItem>
      {isStashTip && (
        <DropdownMenuItem
          variant="destructive"
          onClick={() => request('drop-stash', hash)}
          data-testid={`graph-commit-menu-drop-stash-${shortHash}`}
        >
          <Trash2 className="icon-sm" />
          {t('graph.dropStash', 'Discard stash')}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem
        variant="destructive"
        onClick={() => request('reset', hash)}
        data-testid={`graph-commit-menu-reset-${shortHash}`}
      >
        <History className="icon-sm" />
        {t('graph.resetToHere', 'Reset branch to here')}
      </DropdownMenuItem>
    </>
  );
}

/**
 * Three-dots (kebab) menu for a commit row in the graph — the app-standard
 * affordance (mirrors the sidebar/kanban row menus) for per-commit actions: copy
 * SHA, open on GitHub, and create branch / cherry-pick / checkout / revert /
 * hard-reset. Branch- and worktree-specific actions live on each branch chip's
 * own {@link BranchActionsMenu}.
 */
export function CommitActionsMenu({
  hash,
  shortHash,
  githubUrl,
  effectiveThreadId,
  projectModeId,
  isStashTip = false,
  rebaseEvents = NO_REBASE_EVENTS,
  onSelectRebaseEvent,
  onAfterAction,
  onOpenChange,
  triggerClassName,
  triggerVariant = 'muted',
}: Props) {
  const [open, setOpen] = useState(false);
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };
  const [createBranchOpen, setCreateBranchOpen] = useState(false);
  const { pending, request, cancel, confirm, hasGitContext, createBranch } = useCommitActions({
    effectiveThreadId,
    projectModeId,
    onAfterAction,
  });

  return (
    <>
      <DropdownMenu open={open} onOpenChange={handleOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            variant={triggerVariant}
            size="icon-xs"
            tabIndex={-1}
            onClick={stopPropagation}
            // oxlint-disable shadcn/require-static-classes -- triggerClassName is a caller-provided prop; listRowActionClassName is a static constant
            className={cn(
              triggerClassName
                ? cn('shrink-0', triggerClassName)
                : cn(listRowActionClassName, 'ml-auto'),
            )}
            // oxlint-enable shadcn/require-static-classes
            data-testid={`graph-commit-more-${shortHash}`}
          >
            <MoreVertical className="icon-sm" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          side="bottom"
          className="w-64"
          onClick={stopPropagation}
          // The trigger is out of the tab order (tabIndex -1): handing focus back
          // on close (Escape is a keyboard close, so it would be :focus-visible)
          // left the row outlined as if it had been tabbed to.
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <CommitInfoItems hash={hash} shortHash={shortHash} githubUrl={githubUrl} />
          {onSelectRebaseEvent && (
            <RebaseDetailsItem
              events={rebaseEvents}
              shortHash={shortHash}
              onSelect={(event) => {
                onSelectRebaseEvent(event);
                handleOpenChange(false);
              }}
            />
          )}
          {hasGitContext && (
            <CommitGitItems
              hash={hash}
              shortHash={shortHash}
              isStashTip={isStashTip}
              request={request}
              onCreateBranch={() => setCreateBranchOpen(true)}
            />
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <CommitActionConfirm pending={pending} onConfirm={confirm} onCancel={cancel} />
      <CreateBranchDialog
        open={createBranchOpen}
        onOpenChange={setCreateBranchOpen}
        shortHash={shortHash}
        onCreate={(name) => void createBranch(name, hash)}
      />
    </>
  );
}

/** Keeps a click inside the menu from reaching the commit row under it. */
function stopPropagation(event: { stopPropagation: () => void }) {
  event.stopPropagation();
}

/** "View rebase details" for the commit's rebase events, or nothing when it has none. */
function RebaseDetailsItem({
  events,
  shortHash,
  onSelect,
}: {
  events: GitRebaseReflogEventDTO[];
  shortHash: string;
  onSelect: (event: GitRebaseReflogEventDTO) => void;
}) {
  const { t } = useTranslation();
  const primary = events[0];
  if (!primary) return null;
  const label =
    events.length > 1
      ? t('graph.viewRebaseDetailsCount', {
          count: events.length,
          defaultValue: `View rebase details (${events.length})`,
        })
      : t('graph.viewRebaseDetails', 'View rebase details');
  const scope = rebaseEventScopeLabel(primary);
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        onClick={() => onSelect(primary)}
        data-testid={`graph-commit-menu-rebase-details-${shortHash}`}
      >
        <GitBranch className="icon-sm" />
        <span className="min-w-0 truncate">{scope ? `${label}: ${scope}` : label}</span>
      </DropdownMenuItem>
    </>
  );
}
