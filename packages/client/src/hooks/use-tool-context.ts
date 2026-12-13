import { useActiveView } from '@/hooks/use-active-view';
import { useRightPaneProjectId } from '@/hooks/use-right-pane-target';
import * as variant from '@/lib/thread-variant';
import type { ToolPanelContext } from '@/lib/tool-panels/registry';
import { useAuthStore } from '@/stores/auth-store';
import { useThreadId, useThreadSelector } from '@/stores/thread-context';

/**
 * What the tool catalog's availability rules need, for the thread the
 * workbench acts on (the grid's selected thread while the grid is open).
 * Rendered inside a `ThreadProvider`.
 */
export function useToolContext(): ToolPanelContext {
  const threadId = useThreadId();
  const projectId = useRightPaneProjectId();
  const selfUserId = useAuthStore((s) => s.user?.id ?? null);
  const scratch = useThreadSelector((thread) => variant.isScratch(thread));
  const canShowGit = useThreadSelector(
    (thread) =>
      variant.canDoGitOps(thread) &&
      !(
        !!selfUserId &&
        variant.isReadOnlyShare(thread, selfUserId) &&
        !variant.canViewGitShare(thread, selfUserId)
      ),
  );
  const canShowComments = useThreadSelector((thread) => variant.canShowComments(thread));
  const view = useActiveView().def;
  const board = view.kind === 'composed' && view.board;
  return { hasThread: !!threadId, projectId, scratch, canShowGit, canShowComments, board };
}
