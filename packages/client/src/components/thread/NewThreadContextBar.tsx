import { ChevronDown, GitBranch, GitFork } from 'lucide-react';
import type { ComponentProps } from 'react';
import { useCallback } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useProjectById, useProjectWorktreeBranches } from '@/data/projects/hooks';
import { useBranchSwitch } from '@/hooks/use-branch-switch';
import { useBranchPickerStore } from '@/stores/branch-picker-store';

import { useComposerWorktreeMode } from '../prompt-input/PromptChrome';
import { BranchPicker } from '../SearchablePicker';

interface NewThreadContextBarProps {
  /** Project the new thread targets (its name is shown by `NewThreadGreeting`). */
  projectId?: string;
  /**
   * Name the new worktree branch will get (preview, e.g. `proj/title-xxxxxx`).
   * Shown as the last powerline segment; omit it outside worktree mode.
   */
  worktreeBranch?: string | null;
}

/**
 * The new-thread context bar (branch dropdown, plus the new worktree's branch in
 * worktree mode) rendered at the top of the prompt input, next to the worktree
 * switch. It reads branch data from the shared branch-picker store (populated
 * by the prompt input's own effect). The project is named by
 * `NewThreadGreeting` above the prompt, not in the bar.
 *
 * Used by both the main compose screen (`NewThreadInput`) and the kanban
 * "Add thread" dialog (`SlideUpPrompt`) so the bar stays consistent.
 */
export function NewThreadContextBar({ projectId, worktreeBranch }: NewThreadContextBarProps) {
  // ── Branch picker (shared store) ──
  const setSelectedBranch = useBranchPickerStore((s) => s.setSelectedBranch);
  const currentBranch = useBranchPickerStore((s) => s.currentBranch);

  // ── Branch switch on selection (checkout so ReviewPane shows accurate data) ──
  // In worktree mode the branch is only the new worktree's base: the project
  // directory stays where it is, so there is nothing to check out (and dirty
  // files there must not block the choice).
  const worktreeMode = useComposerWorktreeMode();
  const { ensureBranch, branchSwitchDialog } = useBranchSwitch();
  const handleBranchChange = useCallback(
    async (branch: string) => {
      // Checkout first so the picker only moves once the branch is actually live.
      // ensureBranch is a no-op if already on the target branch, and returns
      // false if the user cancels the dirty-files dialog or the checkout fails.
      if (!worktreeMode && projectId && branch !== currentBranch) {
        const ok = await ensureBranch(projectId, branch);
        if (!ok) return;
      }
      setSelectedBranch(branch);
    },
    [setSelectedBranch, projectId, currentBranch, ensureBranch, worktreeMode],
  );

  return (
    <>
      <div className="flex min-w-0 items-center gap-1" data-testid="new-thread-context">
        <BranchControl projectId={projectId} onChange={handleBranchChange} />
        {worktreeBranch && (
          <span
            className="text-muted-foreground flex min-w-0 items-center gap-1 text-xs"
            data-testid="worktree-preview"
          >
            <GitFork className="icon-xs shrink-0" />
            <span className="truncate font-mono">{worktreeBranch}</span>
          </span>
        )}
      </div>
      {branchSwitchDialog}
    </>
  );
}

/** The branch dropdown, a loading line while branches load, or nothing without branches. */
function BranchControl({
  projectId,
  onChange,
}: {
  projectId?: string;
  onChange: (branch: string) => void;
}) {
  const { t } = useTranslation();
  const worktreeBranches = useProjectWorktreeBranches(projectId);
  const branches = useBranchPickerStore((s) => s.branches);
  const remoteBranches = useBranchPickerStore((s) => s.remoteBranches);
  const defaultBranch = useBranchPickerStore((s) => s.defaultBranch);
  const loading = useBranchPickerStore((s) => s.loading);
  const selectedBranch = useBranchPickerStore((s) => s.selectedBranch);

  if (loading) {
    return (
      <span className="text-muted-foreground flex items-center gap-1.5 px-2 text-xs">
        <Spinner size="none" className="icon-xs" />
        {t('common.loading')}
      </span>
    );
  }
  if (branches.length === 0) return null;
  return (
    <BranchPicker
      trigger={<BranchTrigger label={selectedBranch || t('newThread.selectBranch')} />}
      mobilePresentation="drawer"
      branches={branches}
      remoteBranches={remoteBranches}
      worktreeBranches={worktreeBranches}
      defaultBranch={defaultBranch}
      selected={selectedBranch}
      onChange={onChange}
      showCreateNew
      testId="new-thread-branch-picker"
    />
  );
}

/** The branch dropdown's trigger. Props (incl. `ref`) come from the popover's `asChild`. */
function BranchTrigger({ label, ...rest }: { label: string } & ComponentProps<typeof Button>) {
  return (
    <Button
      {...rest}
      type="button"
      variant="muted-strong"
      size="sm"
      className="max-w-[300px] min-w-0"
      data-testid="new-thread-branch-picker"
    >
      <GitBranch className="icon-xs shrink-0" />
      <span className="truncate font-mono">{label}</span>
      <ChevronDown className="icon-xs shrink-0 opacity-60" />
    </Button>
  );
}

/**
 * "What do you want to do today in" with the project's name on its own line,
 * above the new-thread prompt.
 */
export function NewThreadGreeting({ projectId }: { projectId?: string }) {
  const project = useProjectById(projectId);
  if (!project) return null;
  return (
    <h2
      className="text-muted-foreground mb-10 text-center text-3xl leading-snug font-normal text-balance"
      data-testid="new-thread-greeting"
    >
      <Trans
        i18nKey="newThread.greeting"
        values={{ project: project.name }}
        components={{
          project: (
            <span className="text-foreground block" data-testid="new-thread-greeting-project" />
          ),
        }}
      />
    </h2>
  );
}
