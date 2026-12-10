import { ExternalLink, House, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { BranchBadge } from '@/components/BranchBadge';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { HighlightText } from '@/components/ui/highlight-text';
import { WithTooltip } from '@/components/ui/tooltip';
import { api } from '@/lib/api';
import { toastError } from '@/lib/toast-error';

export interface WorktreeInfo {
  path: string;
  /** Absent for a worktree with a detached HEAD. */
  branch?: string;
  commit: string;
  isMain: boolean;
  /** When a linked worktree was created; absent for the main checkout. */
  createdAtMs?: number;
}

/** What names a worktree: its branch, or its short commit when HEAD is detached. */
export function worktreeLabel(worktree: WorktreeInfo): string;
export function worktreeLabel(worktree: WorktreeInfo | null): string | undefined;
export function worktreeLabel(worktree: WorktreeInfo | null): string | undefined {
  if (!worktree) return undefined;
  return worktree.branch ?? worktree.commit.slice(0, 7);
}

/**
 * A worktree's own actions: open its directory and, for a linked one, delete it.
 * In a thread's ⋮ the thread's own "Open directory" (the same folder) already
 * stands there, so `withOpenDirectory` is off.
 */
export function WorktreeMenuItems({
  worktree,
  removing,
  onRemove,
  withOpenDirectory,
}: {
  worktree: WorktreeInfo;
  removing: boolean;
  onRemove: () => void;
  withOpenDirectory: boolean;
}) {
  const { t } = useTranslation();
  const rowKey = worktreeLabel(worktree);
  return (
    <>
      {withOpenDirectory && (
        <DropdownMenuItem
          onClick={async (e) => {
            e.stopPropagation();
            const result = await api.openDirectory({ path: worktree.path });
            if (result.isErr()) toastError(result.error);
          }}
          data-testid={`worktree-open-directory-${rowKey}`}
        >
          <ExternalLink />
          {t('sidebar.openDirectory')}
        </DropdownMenuItem>
      )}
      {!worktree.isMain && (
        <DropdownMenuItem
          variant="destructive"
          disabled={removing}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          data-testid={`worktree-delete-${rowKey}`}
        >
          <Trash2 />
          {t('dialog.deleteWorktree')}
        </DropdownMenuItem>
      )}
    </>
  );
}

/**
 * The house that marks the repository's original checkout. A linked worktree
 * has no glyph: its chip's worktree icon and "no thread" say what it is.
 */
export function MainCheckoutGlyph() {
  const { t } = useTranslation();
  return (
    <span className="flex size-3.5 shrink-0 items-center justify-center">
      <House
        className="icon-xs text-muted-foreground"
        role="img"
        aria-label={t('worktreeSettings.main')}
        data-testid="worktree-main-icon"
      />
    </span>
  );
}

/** A worktree label's tooltip: its branch (or commit) and where it is on disk. */
function WorktreeLabelTip({ name, path }: { name: string; path: string }) {
  return (
    <span className="flex flex-col">
      <span>{name}</span>
      <span className="text-muted-foreground">{path}</span>
    </span>
  );
}

/**
 * The name of a worktree: its branch, as the History graph's chip draws it (its
 * color, and a worktree icon for a linked worktree's branch), or "detached at
 * <commit>" when it has none.
 */
export function WorktreeBranchLabel({
  worktree,
  query,
}: {
  worktree: WorktreeInfo;
  query: string;
}) {
  const { t } = useTranslation();
  if (worktree.branch) {
    return (
      <WithTooltip
        variant="mono"
        label={<WorktreeLabelTip name={worktree.branch} path={worktree.path} />}
      >
        {/* The trigger is this span: `BranchBadge` does not forward the tooltip's handlers. */}
        <span className="flex min-w-0">
          <BranchBadge
            branch={worktree.branch}
            size="xs"
            inWorktree={!worktree.isMain}
            tooltip={false}
            query={query}
            data-testid={`worktree-branch-${worktree.branch}`}
          />
        </span>
      </WithTooltip>
    );
  }
  const className = 'text-foreground min-w-0 truncate font-mono text-xs leading-5';
  const shortCommit = worktreeLabel(worktree);
  return (
    <WithTooltip
      variant="mono"
      label={<WorktreeLabelTip name={worktree.commit} path={worktree.path} />}
    >
      <span className={className} data-testid={`worktree-detached-${shortCommit}`}>
        <HighlightText
          text={t('worktreeSettings.detached', { commit: shortCommit })}
          query={query}
        />
      </span>
    </WithTooltip>
  );
}
