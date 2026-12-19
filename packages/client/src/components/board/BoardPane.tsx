/**
 * The workbench's Board tool (board-artifacts): the board last opened from a
 * card in the conversation, larger, following the same versions.
 */
import { useTranslation } from 'react-i18next';

import { useBoardToolStore } from '@/stores/board-tool-store';

import { BoardView } from './BoardView';

export function BoardPane() {
  const { t } = useTranslation();
  const boardId = useBoardToolStore((state) => state.boardId);
  if (!boardId) {
    return (
      <div
        className="text-muted-foreground flex h-full items-center justify-center p-4 text-center text-xs"
        data-testid="board-pane-empty"
      >
        {t('board.paneEmpty', 'Open a board from its card in the conversation.')}
      </div>
    );
  }
  return (
    <div className="h-full min-h-0" data-testid="board-pane">
      <BoardView boardId={boardId} className="h-full min-h-0" />
    </div>
  );
}
