/**
 * Draws one board with Whiteboard's renderer, read-only (openspec
 * board-artifacts). This module is the lazy chunk that holds `@dev.fast/canvas`
 * (about 1.3 MB of script and 205 KB of CSS); only `LazyBoardCanvas` imports it.
 *
 * - `canvas.css` is wrapped in `@scope (.review-canvas-root)` by its authors.
 * - `theme.css` declares its tokens on `:root`, some of them funny's
 *   (`--accent`, `--font-sans`, `--font-mono`, `--diff-added`,
 *   `--diff-removed`): imported as is it turns funny's `bg-accent`
 *   transparent app-wide. Its `:root` is moved onto the canvas root, and
 *   `board-theme-css.test.ts` fails if a release adds any other global rule.
 * - The host's theme holds for its life, so a theme change builds a new one.
 */
import '@dev.fast/canvas/canvas.css';
import {
  boardView,
  readOnlyHost,
  Whiteboard,
  WhiteboardProvider,
  type BoardSnapshot,
} from '@dev.fast/canvas';
import themeCss from '@dev.fast/canvas/theme.css?inline';
import { useEffect, useMemo } from 'react';

import type { BoardArtifact } from '@/lib/api/artifacts';
import { cn } from '@/lib/utils';

/** theme.css with its `:root` tokens on the canvas root instead. */
export const SCOPED_BOARD_THEME_CSS = themeCss.replaceAll(':root{', '.review-canvas-root{');

/** The agent's presence, which makes the canvas animate each new version's edit. */
const WORKING = {
  workingCount: 1,
  expiresAt: null,
  activities: [{ activityId: 'agent', slot: 0 }],
} satisfies BoardSnapshot['activity'];

function boardSnapshot(board: BoardArtifact, live: boolean): BoardSnapshot {
  return {
    reviewId: board.id,
    version: board.version,
    title: board.title,
    document: board.document,
    createdAt: board.createdAt,
    ...(board.lastEdit && { lastEdit: board.lastEdit }),
    ...(live && { activity: WORKING }),
  };
}

export default function BoardCanvas({
  board,
  light,
  live,
  className,
}: {
  board: BoardArtifact;
  light: boolean;
  /** The thread's agent is running: new versions are drawn as they arrive. */
  live: boolean;
  className?: string;
}) {
  const host = useMemo(() => readOnlyHost({ theme: light ? 'light' : 'dark' }), [light]);
  useEffect(() => () => host.dispose(), [host]);
  const data = useMemo(() => boardView(boardSnapshot(board, live)), [board, live]);

  return (
    <>
      {/* oxlint-disable-next-line shadcn/no-inline-styles -- the canvas's own theme tokens, scoped to its root (see the module comment) */}
      <style>{SCOPED_BOARD_THEME_CSS}</style>
      <div
        key={light ? 'light' : 'dark'}
        // oxlint-disable-next-line shadcn/no-unknown-classes -- the class @dev.fast/canvas requires, styled by its CSS
        className={cn('review-canvas-root', className)}
        data-testid={`board-canvas-${board.id}`}
      >
        <WhiteboardProvider data={data} host={host} settings={{}}>
          <Whiteboard />
        </WhiteboardProvider>
      </div>
    </>
  );
}
