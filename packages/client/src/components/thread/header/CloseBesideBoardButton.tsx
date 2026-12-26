import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { useActiveView } from '@/hooks/use-active-view';
import { useCloseBesideBoard } from '@/hooks/use-close-beside-board';

/**
 * Closes a thread opened from a board (the kanban board or the factory queue,
 * `?left=<view>`), see {@link useCloseBesideBoard}. Nothing beside the thread
 * list, where the thread is the view itself, nor beside the inbox, which
 * always shows a run.
 */
export function CloseBesideBoardButton() {
  const { t } = useTranslation();
  const close = useCloseBesideBoard();
  const { def } = useActiveView();
  if (!close) return null;
  const inPopup = def.kind === 'composed' && def.threadInPopup;
  return (
    <TooltipIconButton
      tooltip={t('thread.closeBesideBoard', 'Close thread')}
      onClick={close}
      // A popup always shows its close button. Beside a board it is like the
      // grid column's remove button: shown while the pointer is over the
      // thread (`group/thread-panel` on the thread panel).
      reveal={inPopup ? 'none' : 'thread-panel-hover-fade'}
      size="icon-3xs"
      className="shrink-0"
      data-testid="thread-close-beside-board"
    >
      <X className="icon-xs" />
    </TooltipIconButton>
  );
}
