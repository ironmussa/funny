import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { useLeftView } from '@/hooks/use-left-view';
import { useProjectScope } from '@/hooks/use-project-scope';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { LEFT_VIEW_ROUTES } from '@/lib/left-view';
import { scopedViewPath } from '@/lib/project-scope';
import { buildPath } from '@/lib/url';

/**
 * Closes a thread opened beside a board (the kanban board, the factory queue
 * or the inbox, `?left=<view>`): the board fills the window again, for the
 * projects the app is narrowed to. A history entry, so back reopens the thread.
 * Nothing beside the thread list, where the thread is the view itself.
 */
export function CloseBesideBoardButton() {
  const { t } = useTranslation();
  const navigate = useStableNavigate();
  const { view, fillsWindow } = useLeftView();
  const { projectIds } = useProjectScope();
  if (view === 'threads' || fillsWindow) return null;
  return (
    <TooltipIconButton
      tooltip={t('thread.closeBesideBoard', 'Close thread')}
      onClick={() => navigate(buildPath(scopedViewPath(LEFT_VIEW_ROUTES[view], projectIds)))}
      // Like the grid column's remove button: shown while the pointer is over
      // the thread (`group/thread-panel` on the thread panel), in the same size and color.
      reveal="thread-panel-hover-fade"
      className="size-5 shrink-0"
      data-testid="thread-close-beside-board"
    >
      <X className="icon-xs" />
    </TooltipIconButton>
  );
}
