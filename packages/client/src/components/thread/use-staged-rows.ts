import { startTransition, useCallback, useEffect, useState } from 'react';

/** Rows rendered with the thread, counted from its end (where a thread opens). */
export const ROWS_MOUNTED_AT_OPEN = 40;
/** Rows rendered by each later step. */
export const ROWS_MOUNTED_PER_STEP = 60;

interface Stage {
  /** False until the list has had rows: a thread's rows can arrive after it mounts. */
  started: boolean;
  /** How many rows, counted from the start of the list, are not rendered yet. */
  deferred: number;
}

/**
 * How many leading rows wait when a thread of `total` rows opens. A thread
 * that is not much longer than the first batch is rendered whole.
 */
export function deferredAtOpen(total: number): number {
  return total > ROWS_MOUNTED_AT_OPEN * 2 ? total - ROWS_MOUNTED_AT_OPEN : 0;
}

/** How many leading rows still wait after one more step. */
export function deferredAfterStep(deferred: number): number {
  return Math.max(0, deferred - ROWS_MOUNTED_PER_STEP);
}

export interface StagedRows {
  /** The rows before this index show a placeholder instead of their content. */
  deferred: number;
  /** Renders the rows from `index` on now (a row the view is about to show). */
  mountFrom: (index: number) => void;
}

/**
 * Spreads the first render of a long thread over several frames.
 *
 * The list mounts every loaded row. Rendering 200 to 300 rows in the commit
 * that opens a thread held the main thread for about a second. The rows at the
 * end are rendered with the thread; the earlier ones follow in steps, each a
 * transition, so React renders them in slices between frames and an input or a
 * streamed message goes first. Until its step a row is a placeholder of its
 * estimated height, as a row the browser skips offscreen already is.
 *
 * Rows that arrive later (streamed at the end, older ones loaded at the start)
 * are rendered at once: only the opening is staged.
 */
export function useStagedRows(total: number): StagedRows {
  const [stage, setStage] = useState<Stage>(() => ({
    started: total > 0,
    deferred: deferredAtOpen(total),
  }));

  let current = stage;
  if (!stage.started && total > 0) {
    current = { started: true, deferred: deferredAtOpen(total) };
    setStage(current);
  }
  const deferred = Math.min(current.deferred, total);

  useEffect(() => {
    if (deferred === 0) return;
    startTransition(() => {
      setStage((previous) => ({
        ...previous,
        deferred: deferredAfterStep(Math.min(previous.deferred, deferred)),
      }));
    });
  }, [deferred]);

  const mountFrom = useCallback((index: number) => {
    setStage((previous) =>
      index < previous.deferred ? { ...previous, deferred: Math.max(0, index) } : previous,
    );
  }, []);

  return { deferred, mountFrom };
}
