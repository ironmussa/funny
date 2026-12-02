import type { FileDiffSummary } from '@funny/shared';
import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';

import type { SearchBarProps } from '@/components/ui/search-bar';
import { TabsContent } from '@/components/ui/tabs';

import { ChangesFilesPanel } from './ChangesFilesPanel';
import { ChangesToolbar } from './ChangesToolbar';
import {
  type CommitDraftPanelProps,
  CommitDraftDialog,
  RebaseConflictBanner,
} from './CommitDraftPanel';
import { TabSearchRow } from './TabToolbar';
import { type ThreadBranchBarProps, ThreadBranchBar } from './ThreadBranchBar';

interface ReviewChangesTabProps {
  /** Diff-load truncation info — surfaces the yellow banner when files were dropped. */
  truncatedInfo: { truncated: boolean; total: number };
  /** Used for truncation banner counts and file-list state. */
  summaries: FileDiffSummary[];
  /** The thread's current branch and its PR, shown above the file list. */
  branchBar: ThreadBranchBarProps;
  /** SearchBar bundle for filtering the file list. */
  search: SearchBarProps;
  toolbar: ComponentProps<typeof ChangesToolbar>;
  filesPanel: ComponentProps<typeof ChangesFilesPanel>;
  commitDraft: CommitDraftPanelProps;
}

/**
 * The "Changes" tab body — toolbar, refresh and file search, file tree; the commit draft opens from the toolbar.
 * Extracted from ReviewPane.tsx so the orchestrator stops directly importing
 * five children just to forward their props.
 */
/**
 * Inner content of the Changes tab (no Radix Tabs wrapper). Use this directly
 * when the tab gating is handled by a different system (e.g. dockview panels).
 */
export function ReviewChangesTabContent({
  truncatedInfo,
  summaries,
  branchBar,
  search,
  toolbar,
  filesPanel,
  commitDraft,
}: ReviewChangesTabProps) {
  const { t } = useTranslation();
  // The select-all row (where the branch goes) only renders with changed files.
  const hasFiles = filesPanel.summaries.length > 0;

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        {truncatedInfo.truncated && (
          <div className="border-sidebar-border bg-status-warning/10 text-status-warning dark:text-status-warning border-b px-3 py-1.5 text-xs">
            {t('review.truncatedWarning', {
              shown: summaries.length,
              total: truncatedInfo.total,
              defaultValue: `Showing ${summaries.length} of ${truncatedInfo.total} files. Some files were excluded.`,
            })}
          </div>
        )}

        <ChangesToolbar {...toolbar} commitSlot={<CommitDraftDialog {...commitDraft} />} />

        {/* With changed files the branch sits beside the select-all checkbox; without them that row is gone. */}
        {!hasFiles && <ThreadBranchBar {...branchBar} />}

        <TabSearchRow {...search} />

        <ChangesFilesPanel
          {...filesPanel}
          headerExtra={<ThreadBranchBar {...branchBar} inline />}
        />

        <RebaseConflictBanner {...commitDraft} />
      </div>
    </div>
  );
}

/**
 * Legacy entry point used by ReviewPane.tsx — wraps the content in a Radix
 * Tabs `TabsContent` so it can be slotted into the existing Tabs UI. New
 * callers should prefer `ReviewChangesTabContent`.
 */
export function ReviewChangesTab(props: ReviewChangesTabProps) {
  return (
    <TabsContent value="changes" className="flex min-h-0 flex-1 data-hidden:hidden" keepMounted>
      <ReviewChangesTabContent {...props} />
    </TabsContent>
  );
}
