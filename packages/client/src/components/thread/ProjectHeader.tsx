import { memo, useEffect, type ReactNode } from 'react';

import { CORNER_CLEARANCE, cornerClearance } from '@/components/pane-corners/corner-clearance';
import { fetchForThread, fetchProjectStatus } from '@/data/git-status/actions';
import * as variant from '@/lib/thread-variant';
import { cn } from '@/lib/utils';
import { useProjectStore } from '@/stores/project-store';
import { useThreadId, useThreadProjectId, useThreadSelector } from '@/stores/thread-context';

import { MoreActionsMenu } from './header/MoreActionsMenu';
import { ProjectHeaderLeftContent } from './header/ProjectHeaderLeftContent';
import {
  ThreadHeaderActionsBase,
  type ThreadHeaderActionsProps,
} from './header/ThreadHeaderActions';

export const ThreadHeaderActions = memo(function ThreadHeaderActions({
  hideTimeline = false,
  moreActionsReveal,
  ...props
}: ThreadHeaderActionsProps & { moreActionsReveal?: 'col-hover-fade' } = {}) {
  return (
    <ThreadHeaderActionsBase
      {...props}
      renderMoreActions={({ isScratchThread, onOpenInEditor, comments, canShare }) => (
        <MoreActionsMenu
          onOpenInEditor={!isScratchThread ? onOpenInEditor : undefined}
          hideTimeline={hideTimeline}
          comments={comments}
          canShare={canShare}
          reveal={moreActionsReveal}
        />
      )}
    />
  );
});

interface ProjectHeaderProps {
  hideTimeline?: boolean;
  /**
   * Suppress the entire thread action cluster (preview, share,
   * more). `trailing` is still rendered.
   */
  hideActions?: boolean;
  /** Mount the share dialog; see `ThreadHeaderActionsProps.shareDialog`. */
  shareDialog?: boolean;
  /** Show the ⋮ button only on hover of the grid column, like its X. */
  moreActionsReveal?: 'col-hover-fade';
  leading?: ReactNode;
  trailing?: ReactNode;
}

export const ProjectHeader = memo(function ProjectHeader({
  hideTimeline = false,
  hideActions = false,
  shareDialog = true,
  moreActionsReveal,
  leading,
  trailing,
}: ProjectHeaderProps = {}) {
  const activeThreadId = useThreadId();
  const activeThreadProjectId = useThreadProjectId();
  const activeThreadIsScratch = useThreadSelector((t) => variant.isScratch(t));
  // A thread being created is unknown to the server: no actions, no git status yet.
  const unconfirmed = useThreadSelector((t) => variant.isUnconfirmedThread(t));
  const selectedProjectId = useProjectStore((s) => s.selectedProjectId);

  const projectId = activeThreadProjectId ?? selectedProjectId;
  // Fetch git status when activeThread changes
  useEffect(() => {
    if (unconfirmed) return;
    if (activeThreadId) {
      fetchForThread(activeThreadId);
    } else if (selectedProjectId) {
      fetchProjectStatus(selectedProjectId);
    }
  }, [activeThreadId, selectedProjectId, unconfirmed]);

  if (!projectId && !activeThreadIsScratch) return null;

  return (
    <div
      ref={cornerClearance}
      className={cn(
        'border-border flex h-10 shrink-0 items-center border-b px-3',
        CORNER_CLEARANCE,
      )}
    >
      <div className="flex w-full items-center justify-between">
        <ProjectHeaderLeftContent leading={leading} />
        {hideActions || unconfirmed ? (
          trailing ? (
            <div className="flex shrink-0 items-center gap-2">{trailing}</div>
          ) : null
        ) : (
          <ThreadHeaderActions
            hideTimeline={hideTimeline}
            trailing={trailing}
            shareDialog={shareDialog}
            moreActionsReveal={moreActionsReveal}
          />
        )}
      </div>
    </div>
  );
});
