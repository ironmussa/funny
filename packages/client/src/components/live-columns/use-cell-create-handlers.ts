/**
 * What a grid cell does with a thread it sends (openspec
 * `optimistic-thread-create`): the column shows at the send under the id the
 * client chose, the answer leaves it in place (or hands the cell to the id an
 * older runner chose), and a failed create gives the cell back its compose form
 * with the prompt and project.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';

import { fetchForThread } from '@/data/git-status/actions';
import type { GridCellAssignments } from '@/lib/grid-storage';
import { isUnconfirmedThread } from '@/lib/thread-variant';
import { useThreadViewSelect } from '@/stores/thread-context';
import { useUIStore } from '@/stores/ui-store';

import { SCRATCH_PICK } from './scratch-pick';

interface CellCreateDeps {
  gridCells: GridCellAssignments;
  setGridCells: Dispatch<SetStateAction<GridCellAssignments>>;
  setPendingProjectByCell: Dispatch<SetStateAction<Record<number, string>>>;
  assignThreadToCell: (cellIndex: number, threadId: string) => void;
  setGridSelectedThreadId: (threadId: string | null) => void;
}

export function useCellCreateHandlers({
  gridCells,
  setGridCells,
  setPendingProjectByCell,
  assignThreadToCell,
  setGridSelectedThreadId,
}: CellCreateDeps) {
  // The prompt a cell's composer starts with (a failed create's, or an issue's);
  // dropped once the composer took it.
  const [pendingPromptByCell, setPendingPromptByCell] = useState<Record<number, string>>({});
  const gridCellsRef = useRef(gridCells);
  useEffect(() => {
    gridCellsRef.current = gridCells;
  }, [gridCells]);

  const dropPendingPrompt = useCallback((cellIndex: number) => {
    setPendingPromptByCell((prev) => {
      if (!(cellIndex in prev)) return prev;
      const updated = { ...prev };
      delete updated[cellIndex];
      return updated;
    });
  }, []);

  /** The cell's composer starts with `prompt`. */
  const presetPrompt = useCallback((cellIndex: number, prompt: string) => {
    setPendingPromptByCell((prev) => ({ ...prev, [cellIndex]: prompt }));
  }, []);

  /** The send placed the unconfirmed thread: the cell shows its column from now on. */
  const handleSeeded = useCallback(
    (cellIndex: number, threadId: string) => {
      dropPendingPrompt(cellIndex);
      assignThreadToCell(cellIndex, threadId);
    },
    [assignThreadToCell, dropPendingPrompt],
  );

  /**
   * The create answered. Its thread is already in the cell unless the runner
   * chose another id (an older runner): then the returned id takes the cell.
   */
  const handleCreated = useCallback(
    (cellIndex: number, threadId: string) => {
      if (gridCellsRef.current[String(cellIndex)] === threadId) return;
      assignThreadToCell(cellIndex, threadId);
    },
    [assignThreadToCell],
  );

  /** The create failed: the cell composes again on the same project, with the prompt. */
  const handleCreateFailed = useCallback(
    (cellIndex: number, threadId: string, prompt: string, projectId: string | null) => {
      setGridCells((prev) => {
        if (prev[String(cellIndex)] !== threadId) return prev;
        const updated = { ...prev };
        delete updated[String(cellIndex)];
        return updated;
      });
      if (useUIStore.getState().gridSelectedThreadId === threadId) setGridSelectedThreadId(null);
      setPendingProjectByCell((prev) => ({ ...prev, [cellIndex]: projectId ?? SCRATCH_PICK }));
      presetPrompt(cellIndex, prompt);
    },
    [setGridCells, setGridSelectedThreadId, setPendingProjectByCell, presetPrompt],
  );

  /** A cell preset (project picked before typing) was adopted: forget it. */
  const consumePreset = useCallback(
    (cellIndex: number) => {
      setPendingProjectByCell((prev) => {
        if (!(cellIndex in prev)) return prev;
        const updated = { ...prev };
        delete updated[cellIndex];
        return updated;
      });
    },
    [setPendingProjectByCell],
  );

  /** The create callbacks and given-back prompt of one empty cell. */
  const propsFor = (cellIndex: number) => ({
    onCreated: (threadId: string) => handleCreated(cellIndex, threadId),
    onSeeded: (threadId: string) => handleSeeded(cellIndex, threadId),
    onCreateFailed: (threadId: string, prompt: string, projectId: string | null) =>
      handleCreateFailed(cellIndex, threadId, prompt, projectId),
    initialPrompt: pendingPromptByCell[cellIndex],
    onDiscardPrompt: () => dropPendingPrompt(cellIndex),
    onConsumePreset: () => consumePreset(cellIndex),
  });

  return { propsFor, presetPrompt };
}

/**
 * The grid is full-screen, so ProjectHeader's git-status fetch never runs
 * there: fetch for the selected thread so the right pane (review/files) has
 * data to show. A thread being created is unknown to the server until it is
 * confirmed, so its fetch waits for that.
 */
export function useSelectedThreadGitStatus(threadId: string | null): void {
  const unconfirmed = useThreadViewSelect(threadId, isUnconfirmedThread);
  useEffect(() => {
    if (threadId && !unconfirmed) fetchForThread(threadId);
  }, [threadId, unconfirmed]);
}
