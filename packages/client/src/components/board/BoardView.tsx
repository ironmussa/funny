/**
 * A board drawn in the active theme, its newer versions as they arrive
 * (openspec board-artifacts). The renderer is a lazy chunk: nothing of it
 * loads until a board is shown.
 */
import { useTheme } from 'next-themes';
import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';

import { LoadingState } from '@/components/ui/loading-state';
import { useBoard } from '@/data/boards/hooks';
import { isLightTheme } from '@/lib/theme';
import { useThreadById } from '@/lib/thread-selectors';
import { cn } from '@/lib/utils';

const BoardCanvas = lazy(() => import('./BoardCanvas'));

export function BoardView({ boardId, className }: { boardId: string; className?: string }) {
  const { t } = useTranslation();
  const { resolvedTheme } = useTheme();
  const state = useBoard(boardId);
  const thread = useThreadById(state.status === 'ready' ? state.board.threadId : null);

  if (state.status === 'unavailable') {
    return (
      <div
        className={cn('text-muted-foreground flex items-center justify-center text-xs', className)}
        data-testid={`board-unavailable-${boardId}`}
      >
        {t('board.unavailable', 'This board is no longer available.')}
      </div>
    );
  }
  const loading = (
    <LoadingState className={className} label={t('board.loading', 'Loading board…')} />
  );
  if (state.status === 'loading') return loading;
  return (
    <Suspense fallback={loading}>
      <BoardCanvas
        board={state.board}
        light={isLightTheme(resolvedTheme)}
        live={thread?.status === 'running'}
        className={className}
      />
    </Suspense>
  );
}
