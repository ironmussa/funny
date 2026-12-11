import {
  Archive,
  Cherry,
  CloudDownload,
  CloudOff,
  CloudUpload,
  Copy,
  Crosshair,
  ExternalLink,
  FolderGit2,
  FolderX,
  GitBranch,
  GitBranchPlus,
  GitMerge,
  Hash,
  History,
  MoreVertical,
  SquarePen,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  BranchCleanupDialogs,
  type BranchCleanupRequest,
} from '@/components/commit-graph/BranchCleanupDialogs';
import { CreateBranchDialog } from '@/components/commit-graph/CreateBranchDialog';
import { CommitActionConfirm } from '@/components/CommitActionConfirm';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { toast } from '@/components/ui/toast';
import { useCommitActions } from '@/hooks/use-commit-actions';
import type { GitRebaseReflogEventDTO } from '@/lib/api/git';
import { type BranchCleanupTargets, hasCleanupTargets } from '@/lib/branch-cleanup';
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
  /**
   * Local branches at THIS commit that can be pushed (ahead of origin, or not
   * on it: `commitSyncActions`) — each gets a "Push … to origin" entry.
   */
  localBranches?: string[];
  /** The current branch, when it is at this commit and behind origin: a "Pull" entry. */
  pullBranches?: string[];
  /** Push a branch, as the branch card does; without it the menu pushes itself. */
  onPushBranch?: (branch: string) => void;
  /** Pull the current branch, as the branch card does. No "Pull" items without it. */
  onPullBranch?: (branch: string) => void;
  /** Local branches at this commit that can be used as merge/rebase targets. */
  targetBranches?: string[];
  /** Branches at this commit a new thread can start from (see `threadBaseBranchesAt`). */
  threadBranches?: string[];
  /** The commit is the tip of `refs/stash` (stash@{0}): offers "Discard stash". */
  isStashTip?: boolean;
  /** Opens the new-thread composer on a branch. No "New thread" items without it. */
  onCreateThreadFromBranch?: (branch: string) => void;
  /** Focuses the graph on a branch at this commit. No "Focus" items without it. */
  onFocusBranch?: (branch: string) => void;
  rebaseEvents?: GitRebaseReflogEventDTO[];
  onSelectRebaseEvent?: (event: GitRebaseReflogEventDTO) => void;
  /**
   * Worktrees and branches at this commit the menu offers to remove (see
   * `branchCleanupTargets`). No clean-up items without it.
   */
  cleanupTargets?: BranchCleanupTargets;
  /** Reloads the graph and its checkouts after a clean-up; `onAfterAction` without it. */
  onAfterBranchCleanup?: () => void;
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

/** Stable empty default for {@link Props.localBranches} — a literal `[]` default
 * would be a fresh reference each render and churn referential equality. */
const NO_BRANCHES: string[] = [];
const NO_PULL_BRANCHES: string[] = [];
const NO_TARGET_BRANCHES: string[] = [];
const NO_THREAD_BRANCHES: string[] = [];
const NO_REBASE_EVENTS: GitRebaseReflogEventDTO[] = [];
const NO_WORKTREES: BranchCleanupTargets['worktrees'] = [];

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

/** Copies a branch name or worktree path to the clipboard and says so in a toast. */
function useCopyText() {
  const { t } = useTranslation();
  return (value: string) =>
    void navigator.clipboard.writeText(value).then(
      () => toast.success(t('graph.copied', { value, defaultValue: `Copied ${value}` })),
      () => toast.error(t('graph.copyFailed', 'Failed to copy')),
    );
}

/** "Copy branch name" and "Copy worktree path" for the branches at the commit. */
function CopyBranchItems({
  branches,
  worktrees,
}: {
  branches: string[];
  worktrees: BranchCleanupTargets['worktrees'];
}) {
  const { t } = useTranslation();
  const copy = useCopyText();
  return (
    <>
      <BranchActionItems
        id="copy-branch"
        branches={branches}
        icon={<GitBranch className="icon-sm" />}
        groupLabel={t('graph.copyBranchName', 'Copy branch name')}
        itemLabel={(branch) =>
          t('graph.copyBranchNameOf', { branch, defaultValue: `Copy name of ${branch}` })
        }
        onSelect={copy}
      />
      <BranchActionItems
        id="copy-worktree-path"
        branches={worktrees.map((worktree) => worktree.branch)}
        icon={<FolderGit2 className="icon-sm" />}
        groupLabel={t('graph.copyWorktreePath', 'Copy worktree path')}
        itemLabel={(branch) =>
          t('graph.copyWorktreePathOf', { branch, defaultValue: `Copy worktree path of ${branch}` })
        }
        onSelect={(branch) => {
          const worktree = worktrees.find((entry) => entry.branch === branch);
          if (worktree) copy(worktree.worktreePath);
        }}
      />
    </>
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

/** "Merge current branch into …" then "Rebase current branch onto …", one entry or submenu each. */
function TargetBranchItems({
  branches,
  request,
}: {
  branches: string[];
  request: CommitActions['request'];
}) {
  const { t } = useTranslation();
  return (
    <>
      <BranchActionItems
        id="merge-current-into"
        branches={branches}
        icon={<GitMerge className="icon-sm" />}
        groupLabel={t('graph.mergeCurrentInto', 'Merge current branch into')}
        itemLabel={(branch) =>
          t('graph.mergeCurrentIntoBranch', {
            branch,
            defaultValue: `Merge current branch into ${branch}`,
          })
        }
        onSelect={(branch) => request('merge-current-into', branch)}
      />
      <BranchActionItems
        id="rebase-current-onto"
        branches={branches}
        icon={<GitBranch className="icon-sm" />}
        groupLabel={t('graph.rebaseCurrentOnto', 'Rebase current branch onto')}
        itemLabel={(branch) =>
          t('graph.rebaseCurrentOntoBranch', {
            branch,
            defaultValue: `Rebase current branch onto ${branch}`,
          })
        }
        onSelect={(branch) => request('rebase-current-onto', branch)}
      />
    </>
  );
}

/** The actions on the commit itself: cherry-pick, checkout, revert, discard stash, reset. */
function CommitHistoryItems({
  hash,
  shortHash,
  isStashTip,
  request,
}: {
  hash: string;
  shortHash: string;
  isStashTip: boolean;
  request: CommitActions['request'];
}) {
  const { t } = useTranslation();
  return (
    <>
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

/** The props the trigger and the dialogs use; the rest say which items the menu shows. */
type MenuShellKeys =
  | 'effectiveThreadId'
  | 'projectModeId'
  | 'onAfterAction'
  | 'onAfterBranchCleanup'
  | 'onOpenChange'
  | 'triggerClassName'
  | 'triggerVariant';

/** What the git items need from {@link useCommitActions} and the menu around them. */
interface CommitGitActions {
  request: CommitActions['request'];
  /** Pushes a branch from the menu itself, when the parent gives no `onPushBranch`. */
  pushBranch: CommitActions['pushBranch'];
  /** Opens the "Create branch" dialog. */
  onCreateBranch: () => void;
  /** Opens the confirmation of a worktree removal or branch deletion. */
  onCleanup: (request: BranchCleanupRequest) => void;
}

type CommitGitItemsProps = CommitGitActions &
  Pick<
    Props,
    | 'hash'
    | 'shortHash'
    | 'localBranches'
    | 'pullBranches'
    | 'onPushBranch'
    | 'onPullBranch'
    | 'targetBranches'
    | 'isStashTip'
    | 'onCreateThreadFromBranch'
    | 'cleanupTargets'
  > & { threadBranches: string[] };

/** Everything the menu offers once there is a git context: sync, threads, branches, history. */
function CommitGitItems({
  hash,
  shortHash,
  localBranches = NO_BRANCHES,
  pullBranches = NO_PULL_BRANCHES,
  onPushBranch,
  onPullBranch,
  targetBranches = NO_TARGET_BRANCHES,
  threadBranches,
  isStashTip = false,
  onCreateThreadFromBranch,
  request,
  pushBranch,
  onCreateBranch,
  cleanupTargets,
  onCleanup,
}: CommitGitItemsProps) {
  const { t } = useTranslation();
  const push = onPushBranch ?? ((branch: string) => void pushBranch(branch));
  return (
    <>
      <SyncBranchItems
        pushBranches={localBranches}
        pullBranches={onPullBranch ? pullBranches : NO_PULL_BRANCHES}
        onPush={(b) => push(b)}
        onPull={(b) => onPullBranch?.(b)}
      />
      <DropdownMenuSeparator />
      {onCreateThreadFromBranch && (
        <NewThreadItems branches={threadBranches} onCreate={onCreateThreadFromBranch} />
      )}
      <DropdownMenuItem
        onClick={onCreateBranch}
        data-testid={`graph-commit-menu-create-branch-${shortHash}`}
      >
        <GitBranchPlus className="icon-sm" />
        {t('graph.createBranchHere', 'Create branch from here')}
      </DropdownMenuItem>
      <TargetBranchItems branches={targetBranches} request={request} />
      <CommitHistoryItems
        hash={hash}
        shortHash={shortHash}
        isStashTip={isStashTip}
        request={request}
      />
      <BranchCleanupItems targets={cleanupTargets} onCleanup={onCleanup} />
    </>
  );
}

type CommitMenuItemsProps = Omit<Props, MenuShellKeys> &
  CommitGitActions & {
    hasGitContext: boolean;
    /** Closes the dropdown (after picking a rebase event, which opens a dialog). */
    onClose: () => void;
  };

/** The menu's items, in order: commit info, rebase details, focus, then the git actions. */
function CommitMenuItems({
  hash,
  shortHash,
  githubUrl,
  threadBranches = NO_THREAD_BRANCHES,
  onFocusBranch,
  rebaseEvents = NO_REBASE_EVENTS,
  onSelectRebaseEvent,
  hasGitContext,
  onClose,
  ...gitItems
}: CommitMenuItemsProps) {
  return (
    <>
      <CommitInfoItems hash={hash} shortHash={shortHash} githubUrl={githubUrl} />
      <CopyBranchItems
        branches={threadBranches}
        worktrees={gitItems.cleanupTargets?.worktrees ?? NO_WORKTREES}
      />
      {onSelectRebaseEvent && (
        <RebaseDetailsItem
          events={rebaseEvents}
          shortHash={shortHash}
          onSelect={(event) => {
            onSelectRebaseEvent(event);
            onClose();
          }}
        />
      )}
      {onFocusBranch && <FocusBranchItems branches={threadBranches} onFocus={onFocusBranch} />}
      {hasGitContext && (
        <CommitGitItems
          {...gitItems}
          hash={hash}
          shortHash={shortHash}
          threadBranches={threadBranches}
        />
      )}
    </>
  );
}

/**
 * Three-dots (kebab) menu for a commit row in the graph — the app-standard
 * affordance (mirrors the sidebar/kanban row menus) for per-row actions: copy
 * SHA, open on GitHub, and checkout / revert / hard-reset. All mutating logic is
 * delegated to the shared {@link useCommitActions} hook so it stays in sync with
 * the CommitDetailDialog instead of re-implementing it.
 *
 * Hidden until the row is hovered (or the menu is open), like the other row
 * kebabs; the parent row supplies the `group` class.
 */
export function CommitActionsMenu({
  effectiveThreadId,
  projectModeId,
  onAfterAction,
  onOpenChange,
  triggerClassName,
  triggerVariant = 'muted',
  onAfterBranchCleanup,
  ...items
}: Props) {
  const { hash, shortHash, cleanupTargets } = items;
  const [cleanup, setCleanup] = useState<BranchCleanupRequest | null>(null);
  const [open, setOpen] = useState(false);
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };
  const [createBranchOpen, setCreateBranchOpen] = useState(false);
  const { pending, request, cancel, confirm, hasGitContext, pushBranch, createBranch } =
    useCommitActions({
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
          <CommitMenuItems
            {...items}
            hasGitContext={hasGitContext}
            request={request}
            pushBranch={pushBranch}
            onCreateBranch={() => setCreateBranchOpen(true)}
            onCleanup={setCleanup}
            onClose={() => handleOpenChange(false)}
          />
        </DropdownMenuContent>
      </DropdownMenu>
      <CommitActionConfirm pending={pending} onConfirm={confirm} onCancel={cancel} />
      <CreateBranchDialog
        open={createBranchOpen}
        onOpenChange={setCreateBranchOpen}
        shortHash={shortHash}
        onCreate={(name) => void createBranch(name, hash)}
      />
      {cleanupTargets?.projectId && (
        <BranchCleanupDialogs
          projectId={cleanupTargets.projectId}
          request={cleanup}
          onClose={() => setCleanup(null)}
          onDone={onAfterBranchCleanup ?? onAfterAction}
        />
      )}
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

/**
 * One action offered for several branches at the commit: a single item naming the
 * branch when there is one, a submenu listing the branches when there are more.
 * Each branch item keeps its `graph-commit-menu-<id>-<branch>` test id either way.
 */
function BranchActionItems({
  id,
  branches,
  icon,
  groupLabel,
  itemLabel,
  onSelect,
}: {
  id: string;
  branches: string[];
  icon: ReactNode;
  /** The submenu's label, without a branch ("Push to origin"). */
  groupLabel: string;
  /** The single item's label, with its branch ("Push main to origin"). */
  itemLabel: (branch: string) => string;
  onSelect: (branch: string) => void;
}) {
  const [only] = branches;
  if (only === undefined) return null;
  if (branches.length === 1) {
    return (
      <DropdownMenuItem
        onClick={() => onSelect(only)}
        data-testid={`graph-commit-menu-${id}-${only}`}
      >
        {icon}
        <span className="min-w-0 truncate">{itemLabel(only)}</span>
      </DropdownMenuItem>
    );
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger data-testid={`graph-commit-menu-${id}-group`}>
        {icon}
        <span className="min-w-0 truncate">{groupLabel}</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-w-80">
        {branches.map((branch) => (
          <DropdownMenuItem
            key={branch}
            onClick={() => onSelect(branch)}
            data-testid={`graph-commit-menu-${id}-${branch}`}
          >
            <span className="min-w-0 truncate font-mono">{branch}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** "Pull … from origin" and "Push … to origin" for the branches at the commit. */
function SyncBranchItems({
  pushBranches,
  pullBranches,
  onPush,
  onPull,
}: {
  pushBranches: string[];
  pullBranches: string[];
  onPush: (branch: string) => void;
  onPull: (branch: string) => void;
}) {
  const { t } = useTranslation();
  if (pushBranches.length === 0 && pullBranches.length === 0) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <BranchActionItems
        id="pull"
        branches={pullBranches}
        icon={<CloudDownload className="icon-sm" />}
        groupLabel={t('graph.pullFromOrigin', 'Pull from origin')}
        itemLabel={(branch) =>
          t('graph.pullBranchFromOrigin', { branch, defaultValue: `Pull ${branch} from origin` })
        }
        onSelect={onPull}
      />
      <BranchActionItems
        id="push"
        branches={pushBranches}
        icon={<CloudUpload className="icon-sm" />}
        groupLabel={t('graph.pushToOrigin', 'Push to origin')}
        itemLabel={(branch) =>
          t('graph.pushBranchToOrigin', { branch, defaultValue: `Push ${branch} to origin` })
        }
        onSelect={onPush}
      />
    </>
  );
}

/** "Focus on …" for the branches at the commit. */
function FocusBranchItems({
  branches,
  onFocus,
}: {
  branches: string[];
  onFocus: (branch: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <BranchActionItems
      id="focus"
      branches={branches}
      icon={<Crosshair className="icon-sm" />}
      groupLabel={t('graph.focusOn', 'Focus on')}
      itemLabel={(branch) =>
        t('graph.focusOnBranch', { branch, defaultValue: `Focus on ${branch}` })
      }
      onSelect={onFocus}
    />
  );
}

/** "New thread from …" for the branches a thread can start from. */
function NewThreadItems({
  branches,
  onCreate,
}: {
  branches: string[];
  onCreate: (branch: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <BranchActionItems
      id="new-thread"
      branches={branches}
      icon={<SquarePen className="icon-sm" />}
      groupLabel={t('graph.newThreadFrom', 'New thread from')}
      itemLabel={(branch) =>
        t('graph.newThreadFromBranch', { branch, defaultValue: `New thread from ${branch}` })
      }
      onSelect={onCreate}
    />
  );
}

/**
 * "Remove worktree of …", "Archive thread and remove worktree of …", "Delete
 * branch …" and "Delete … on origin" for the branches at the commit; each opens
 * its confirmation.
 */
function BranchCleanupItems({
  targets,
  onCleanup,
}: {
  targets: BranchCleanupTargets | undefined;
  onCleanup: (request: BranchCleanupRequest) => void;
}) {
  const { t } = useTranslation();
  if (!targets || !hasCleanupTargets(targets)) return null;
  const worktreeOf = (list: BranchCleanupTargets['removeWorktree'], branch: string) =>
    list.find((target) => target.branch === branch);
  return (
    <>
      <DropdownMenuSeparator />
      <BranchActionItems
        id="remove-worktree"
        branches={targets.removeWorktree.map((target) => target.branch)}
        icon={<FolderX className="icon-sm" />}
        groupLabel={t('graph.cleanup.removeWorktree')}
        itemLabel={(branch) => t('graph.cleanup.removeWorktreeOf', { branch })}
        onSelect={(branch) => {
          const target = worktreeOf(targets.removeWorktree, branch);
          if (target) onCleanup({ kind: 'remove-worktree', target });
        }}
      />
      <BranchActionItems
        id="archive-thread"
        branches={targets.archiveThread.map((target) => target.branch)}
        icon={<Archive className="icon-sm" />}
        groupLabel={t('graph.cleanup.archiveThread')}
        itemLabel={(branch) => t('graph.cleanup.archiveThreadOf', { branch })}
        onSelect={(branch) => {
          const target = worktreeOf(targets.archiveThread, branch);
          if (target) onCleanup({ kind: 'archive-thread', target });
        }}
      />
      <BranchActionItems
        id="delete-branch"
        branches={targets.deleteLocal}
        icon={<Trash2 className="icon-sm" />}
        groupLabel={t('graph.cleanup.deleteBranch')}
        itemLabel={(branch) => t('graph.cleanup.deleteBranchNamed', { branch })}
        onSelect={(branch) => onCleanup({ kind: 'delete-local', branch })}
      />
      <BranchActionItems
        id="delete-remote-branch"
        branches={targets.deleteRemote}
        icon={<CloudOff className="icon-sm" />}
        groupLabel={t('graph.cleanup.deleteOnOrigin')}
        itemLabel={(branch) => t('graph.cleanup.deleteOnOriginNamed', { branch })}
        onSelect={(branch) => onCleanup({ kind: 'delete-remote', branch })}
      />
    </>
  );
}
