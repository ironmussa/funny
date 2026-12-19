/**
 * A board in the thread's timeline (board-artifacts): where the agent created
 * it, drawn live as its versions arrive, with a button to open it larger in
 * the workbench. The canvas mounts only once the card comes near the visible
 * area, so a long thread loads none of it until a board is seen.
 */
import type { ThreadEvent } from '@funny/shared';
import { parseBoardCreatedEventData } from '@funny/shared/contracts/board-created';
import { Maximize2, Presentation } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { WithTooltip } from '@/components/ui/tooltip';
import { useNearViewport } from '@/hooks/use-near-viewport';

import { BoardView } from './BoardView';
import { openBoardInWorkbench } from './open-board';

export const BoardEventCard = memo(function BoardEventCard({ event }: { event: ThreadEvent }) {
  const { t } = useTranslation();
  const [ref, near] = useNearViewport<HTMLDivElement>();
  const data = parseBoardCreatedEventData(event.data);
  if (!data) return null;
  const openLabel = t('board.openInTab', 'Open in a tab');

  return (
    <div
      ref={ref}
      className="border-border max-w-full overflow-hidden rounded-lg border text-sm"
      data-testid={`board-card-${data.artifactId}`}
    >
      <div className="border-border flex items-center gap-2 border-b px-3 py-1.5">
        <Presentation className="icon-sm text-muted-foreground shrink-0" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium">{data.title}</span>
        <WithTooltip label={openLabel}>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={openLabel}
            data-testid={`board-card-open-${data.artifactId}`}
            onClick={() => openBoardInWorkbench(data.artifactId)}
          >
            <Maximize2 className="icon-xs" />
          </Button>
        </WithTooltip>
      </div>
      {/* A fixed height (MemoizedMessageList.measurement estimates 500 for the card): the canvas scrolls inside it. */}
      <div className="h-[460px] min-h-0">
        {near ? <BoardView boardId={data.artifactId} className="h-full min-h-0" /> : null}
      </div>
    </div>
  );
});
