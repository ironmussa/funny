import {
  Archive,
  CloudDownload,
  CloudOff,
  CloudUpload,
  Crosshair,
  FolderGit2,
  FolderX,
  GitBranch,
  GitMerge,
  MoreVertical,
  SquarePen,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  BranchCleanupDialogs,
  type BranchCleanupRequest,
} from '@/components/commit-graph/BranchCleanupDialogs';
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
import type { BranchCleanupTargets, WorktreeCleanupTarget } from '@/lib/branch-cleanup';
import { type FoldedRef, isStashRef } from '@/lib/graph-refs';

export interface BranchActionsMenuProps {
  /** Branch name (without `origin/` for remote-only refs). */
  branch: string;
  /** Linked worktree path for this branch, if checked out in one (for "Copy worktree path"). */
  worktreePath?: string;
  effectiveThreadId?: string;
  projectModeId: string | null;
  /** True when this branch can be pushed (ahead of origin or local-only). */
  canPush?: boolean;
  /** True when this branch is current and behind origin. */
  canPull?: boolean;
  onPushBranch?: (branch: string) => void;
  onPullBranch?: (branch: string) => void;
  /** True when the current branch can merge into or rebase onto this branch. */
  isMergeRebaseTarget?: boolean;
  /** Opens the new-thread composer on this branch. */
  onCreateThreadFromBranch?: (branch: string) => void;
  /** Focuses the graph on this branch. */
  onFocusBranch?: (branch: string) => void;
  /** Project id for worktree/branch cleanup dialogs. */
  cleanupProjectId?: string;
  removeWorktreeTarget?: WorktreeCleanupTarget;
  archiveThreadTarget?: WorktreeCleanupTarget;
  canDeleteLocal?: boolean;
  canDeleteRemote?: boolean;
  /** Reload the graph log after a mutating action. */
  onAfterAction: () => void;
  /** Reload the graph and its checkouts after a clean-up; `onAfterAction` without it. */
  onAfterBranchCleanup?: () => void;
}

type CommitActions = ReturnType<typeof useCommitActions>;

function stopPropagation(event: { stopPropagation: () => void }) {
  event.stopPropagation();
}

/** Copies a branch name or worktree path to the clipboard and says so in a toast. */
function useCopyText() {
  const { t } = useTranslation();
  return (value: string) =>
    void navigator.clipboard.writeText(value).then(
      () => toast.success(t('graph.copied', { value, defaultValue: `Copied ${value}` })),
      () => toast.error(t('graph.copyFailed', 'Failed to copy')),
    );
}

function BranchCopyItems({ branch, worktreePath }: { branch: string; worktreePath?: string }) {
  const { t } = useTranslation();
  const copy = useCopyText();
  return (
    <>
      <DropdownMenuItem
        onClick={() => copy(branch)}
        data-testid={`graph-branch-menu-copy-branch-${branch}`}
      >
        <GitBranch className="icon-sm" />
        <span className="min-w-0 truncate">{t('graph.copyBranchName', 'Copy branch name')}</span>
      </DropdownMenuItem>
      {worktreePath && (
        <DropdownMenuItem
          onClick={() => copy(worktreePath)}
          data-testid={`graph-branch-menu-copy-worktree-path-${branch}`}
        >
          <FolderGit2 className="icon-sm" />
          <span className="min-w-0 truncate">
            {t('graph.copyWorktreePath', 'Copy worktree path')}
          </span>
        </DropdownMenuItem>
      )}
    </>
  );
}

function BranchSyncItems({
  branch,
  canPush,
  canPull,
  onPush,
  onPull,
}: {
  branch: string;
  canPush: boolean;
  canPull: boolean;
  onPush: () => void;
  onPull?: () => void;
}) {
  const { t } = useTranslation();
  const showPull = canPull && !!onPull;
  if (!canPush && !showPull) return null;
  return (
    <>
      <DropdownMenuSeparator />
      {showPull && (
        <DropdownMenuItem onClick={onPull} data-testid={`graph-branch-menu-pull-${branch}`}>
          <CloudDownload className="icon-sm" />
          <span className="min-w-0 truncate">{t('graph.pullFromOrigin', 'Pull from origin')}</span>
        </DropdownMenuItem>
      )}
      {canPush && (
        <DropdownMenuItem onClick={onPush} data-testid={`graph-branch-menu-push-${branch}`}>
          <CloudUpload className="icon-sm" />
          <span className="min-w-0 truncate">{t('graph.pushToOrigin', 'Push to origin')}</span>
        </DropdownMenuItem>
      )}
    </>
  );
}

function BranchWorkflowItems({
  branch,
  isMergeRebaseTarget,
  onCreateThreadFromBranch,
  request,
}: {
  branch: string;
  isMergeRebaseTarget?: boolean;
  onCreateThreadFromBranch?: (branch: string) => void;
  request: CommitActions['request'];
}) {
  const { t } = useTranslation();
  if (!onCreateThreadFromBranch && !isMergeRebaseTarget) return null;
  return (
    <>
      <DropdownMenuSeparator />
      {onCreateThreadFromBranch && (
        <DropdownMenuItem
          onClick={() => onCreateThreadFromBranch(branch)}
          data-testid={`graph-branch-menu-new-thread-${branch}`}
        >
          <SquarePen className="icon-sm" />
          <span className="min-w-0 truncate">
            {t('graph.newThreadFromBranch', {
              branch,
              defaultValue: `New thread from ${branch}`,
            })}
          </span>
        </DropdownMenuItem>
      )}
      {isMergeRebaseTarget && (
        <>
          <DropdownMenuItem
            onClick={() => request('merge-current-into', branch)}
            data-testid={`graph-branch-menu-merge-current-into-${branch}`}
          >
            <GitMerge className="icon-sm" />
            <span className="min-w-0 truncate">
              {t('graph.mergeCurrentIntoBranch', {
                branch,
                defaultValue: `Merge current branch into ${branch}`,
              })}
            </span>
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => request('rebase-current-onto', branch)}
            data-testid={`graph-branch-menu-rebase-current-onto-${branch}`}
          >
            <GitBranch className="icon-sm" />
            <span className="min-w-0 truncate">
              {t('graph.rebaseCurrentOntoBranch', {
                branch,
                defaultValue: `Rebase current branch onto ${branch}`,
              })}
            </span>
          </DropdownMenuItem>
        </>
      )}
    </>
  );
}

function BranchCleanupItems({
  branch,
  removeWorktreeTarget,
  archiveThreadTarget,
  canDeleteLocal,
  canDeleteRemote,
  onCleanup,
}: {
  branch: string;
  removeWorktreeTarget?: WorktreeCleanupTarget;
  archiveThreadTarget?: WorktreeCleanupTarget;
  canDeleteLocal?: boolean;
  canDeleteRemote?: boolean;
  onCleanup: (request: BranchCleanupRequest) => void;
}) {
  const { t } = useTranslation();
  if (!removeWorktreeTarget && !archiveThreadTarget && !canDeleteLocal && !canDeleteRemote) {
    return null;
  }
  return (
    <>
      <DropdownMenuSeparator />
      {removeWorktreeTarget && (
        <DropdownMenuItem
          variant="destructive"
          onClick={() => onCleanup({ kind: 'remove-worktree', target: removeWorktreeTarget })}
          data-testid={`graph-branch-menu-remove-worktree-${branch}`}
        >
          <FolderX className="icon-sm" />
          <span className="min-w-0 truncate">
            {t('graph.cleanup.removeWorktree', 'Remove worktree')}
          </span>
        </DropdownMenuItem>
      )}
      {archiveThreadTarget && (
        <DropdownMenuItem
          variant="destructive"
          onClick={() => onCleanup({ kind: 'archive-thread', target: archiveThreadTarget })}
          data-testid={`graph-branch-menu-archive-thread-${branch}`}
        >
          <Archive className="icon-sm" />
          <span className="min-w-0 truncate">
            {t('graph.cleanup.archiveThread', 'Archive thread and remove worktree')}
          </span>
        </DropdownMenuItem>
      )}
      {canDeleteLocal && (
        <DropdownMenuItem
          variant="destructive"
          onClick={() => onCleanup({ kind: 'delete-local', branch })}
          data-testid={`graph-branch-menu-delete-branch-${branch}`}
        >
          <Trash2 className="icon-sm" />
          <span className="min-w-0 truncate">
            {t('graph.cleanup.deleteBranch', 'Delete branch')}
          </span>
        </DropdownMenuItem>
      )}
      {canDeleteRemote && (
        <DropdownMenuItem
          variant="destructive"
          onClick={() => onCleanup({ kind: 'delete-remote', branch })}
          data-testid={`graph-branch-menu-delete-remote-branch-${branch}`}
        >
          <CloudOff className="icon-sm" />
          <span className="min-w-0 truncate">
            {t('graph.cleanup.deleteOnOrigin', 'Delete on origin')}
          </span>
        </DropdownMenuItem>
      )}
    </>
  );
}

type BranchMenuContentProps = Pick<
  BranchActionsMenuProps,
  | 'branch'
  | 'worktreePath'
  | 'canPush'
  | 'canPull'
  | 'onPushBranch'
  | 'onPullBranch'
  | 'isMergeRebaseTarget'
  | 'onCreateThreadFromBranch'
  | 'onFocusBranch'
  | 'removeWorktreeTarget'
  | 'archiveThreadTarget'
  | 'canDeleteLocal'
  | 'canDeleteRemote'
> & {
  hasGitContext: boolean;
  request: CommitActions['request'];
  pushBranch: CommitActions['pushBranch'];
  onCleanup: (request: BranchCleanupRequest) => void;
};

function BranchMenuContent({
  hasGitContext,
  request,
  pushBranch,
  onCleanup,
  ...menu
}: BranchMenuContentProps) {
  const { t } = useTranslation();
  const { branch } = menu;
  const push = menu.onPushBranch ?? ((b: string) => void pushBranch(b));
  return (
    <>
      <BranchCopyItems branch={branch} worktreePath={menu.worktreePath} />
      {menu.onFocusBranch && (
        <DropdownMenuItem
          onClick={() => menu.onFocusBranch?.(branch)}
          data-testid={`graph-branch-menu-focus-${branch}`}
        >
          <Crosshair className="icon-sm" />
          <span className="min-w-0 truncate">
            {t('graph.focusOnBranch', { branch, defaultValue: `Focus on ${branch}` })}
          </span>
        </DropdownMenuItem>
      )}
      {hasGitContext && (
        <>
          <BranchSyncItems
            branch={branch}
            canPush={!!menu.canPush}
            canPull={!!menu.canPull}
            onPush={() => push(branch)}
            onPull={menu.onPullBranch ? () => menu.onPullBranch?.(branch) : undefined}
          />
          <BranchWorkflowItems
            branch={branch}
            isMergeRebaseTarget={menu.isMergeRebaseTarget}
            onCreateThreadFromBranch={menu.onCreateThreadFromBranch}
            request={request}
          />
          <BranchCleanupItems
            branch={branch}
            removeWorktreeTarget={menu.removeWorktreeTarget}
            archiveThreadTarget={menu.archiveThreadTarget}
            canDeleteLocal={menu.canDeleteLocal}
            canDeleteRemote={menu.canDeleteRemote}
            onCleanup={onCleanup}
          />
        </>
      )}
    </>
  );
}

/**
 * Three-dots (kebab) menu for a single branch/worktree chip in the History
 * commit graph. Keeps branch- and worktree-specific actions on the chip itself
 * instead of nesting them in submenus under the commit row's menu.
 */
export function BranchActionsMenu(props: BranchActionsMenuProps) {
  const {
    branch,
    effectiveThreadId,
    projectModeId,
    cleanupProjectId,
    onAfterAction,
    onAfterBranchCleanup,
  } = props;
  const { t } = useTranslation();
  const [cleanup, setCleanup] = useState<BranchCleanupRequest | null>(null);
  const { pending, request, cancel, confirm, hasGitContext, pushBranch } = useCommitActions({
    effectiveThreadId,
    projectModeId,
    onAfterAction,
  });

  return (
    <>
      {/* Shown on hover of its own branch line (GraphRefChips' group/ref-line),
          not of the whole commit row, so a row with several branches shows one ⋮. */}
      <span className="inline-flex shrink-0 items-center opacity-0 transition-opacity group-hover/ref-line:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="muted-strong"
              size="inline"
              tabIndex={-1}
              aria-label={t('graph.branchActions', {
                branch,
                defaultValue: `Actions for ${branch}`,
              })}
              onPointerDown={stopPropagation}
              onClick={stopPropagation}
              data-testid={`graph-branch-more-${branch}`}
            >
              <MoreVertical className="icon-xs" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            side="bottom"
            className="w-64"
            onClick={stopPropagation}
            onCloseAutoFocus={(e) => e.preventDefault()}
          >
            <BranchMenuContent
              {...props}
              hasGitContext={hasGitContext}
              request={request}
              pushBranch={pushBranch}
              onCleanup={setCleanup}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
      <CommitActionConfirm pending={pending} onConfirm={confirm} onCancel={cancel} />
      {cleanupProjectId && (
        <BranchCleanupDialogs
          projectId={cleanupProjectId}
          request={cleanup}
          onClose={() => setCleanup(null)}
          onDone={onAfterBranchCleanup ?? onAfterAction}
        />
      )}
    </>
  );
}

/** The branch name for a ref chip, or null for tags, HEAD and stash. */
function menuBranchName(gitRef: FoldedRef): string | null {
  if (gitRef.kind === 'tag' || gitRef.name === 'HEAD' || isStashRef(gitRef.name)) return null;
  if (gitRef.kind === 'remote') {
    const slash = gitRef.name.indexOf('/');
    return slash >= 0 ? gitRef.name.slice(slash + 1) : gitRef.name;
  }
  return gitRef.name;
}

export interface BranchMenuContext {
  cleanupTargets: BranchCleanupTargets;
  syncActions: { push: string[]; pull: string[] };
  targetBranches: string[];
  threadBranches: string[];
  effectiveThreadId?: string;
  projectModeId: string | null;
  onFocusBranch?: (branch: string) => void;
  onPushBranch: (branch: string) => void;
  onPullCurrentBranch: (branch: string) => void;
  onCreateThreadFromBranch: ((branch: string) => void) | null;
  onAfterAction: () => void;
  onAfterBranchCleanup?: () => void;
}

function localBranchFields(branch: string, isLocal: boolean, ctx: BranchMenuContext) {
  if (!isLocal) return {};
  const { cleanupTargets, syncActions, targetBranches } = ctx;
  return {
    worktreePath: cleanupTargets.worktrees.find((entry) => entry.branch === branch)?.worktreePath,
    canPush: syncActions.push.includes(branch),
    isMergeRebaseTarget: targetBranches.includes(branch),
    removeWorktreeTarget: cleanupTargets.removeWorktree.find((target) => target.branch === branch),
    archiveThreadTarget: cleanupTargets.archiveThread.find((target) => target.branch === branch),
    canDeleteLocal: cleanupTargets.deleteLocal.includes(branch),
    canDeleteRemote: cleanupTargets.deleteRemote.includes(branch),
  };
}

/** Renders {@link BranchActionsMenu} for a folded branch ref, or null for tags/HEAD/stash. */
export function GraphRefBranchMenu({
  gitRef,
  context,
}: {
  gitRef: FoldedRef;
  context: BranchMenuContext;
}) {
  const branch = menuBranchName(gitRef);
  if (!branch) return null;
  const local = localBranchFields(branch, gitRef.kind === 'local', context);
  return (
    <BranchActionsMenu
      branch={branch}
      {...local}
      effectiveThreadId={context.effectiveThreadId}
      projectModeId={context.projectModeId}
      canPull={context.syncActions.pull.includes(branch)}
      onPushBranch={context.onPushBranch}
      onPullBranch={context.onPullCurrentBranch}
      onCreateThreadFromBranch={
        context.onCreateThreadFromBranch && context.threadBranches.includes(branch)
          ? context.onCreateThreadFromBranch
          : undefined
      }
      onFocusBranch={context.onFocusBranch}
      cleanupProjectId={context.cleanupTargets.projectId || undefined}
      onAfterAction={context.onAfterAction}
      onAfterBranchCleanup={context.onAfterBranchCleanup ?? context.onAfterAction}
    />
  );
}
