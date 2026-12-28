import { create } from 'zustand';

import { checkoutChanged, checkoutMayHaveChanged } from '@/data/git/ask';
import { readThreadRow } from '@/data/threads/read';

interface ReviewJumpTarget {
  path: string;
  line: number | null;
}

interface ReviewPaneState {
  /**
   * Monotonically increasing counter. Each increment signals that a
   * file-modifying tool call was detected for `dirtyThreadId`.
   */
  dirtySignal: number;
  /** The threadId that triggered the latest dirty signal. */
  dirtyThreadId: string | null;
  /** The folders the last signal named. */
  dirtyCheckouts: readonly string[];

  /**
   * Per-thread/project flag indicating an AI commit-message generation is
   * in flight.  Keyed by draftId (threadId or projectModeId).
   */
  generatingCommitMsg: Record<string, boolean>;

  /** Target file and 1-indexed line requested by a codeTour or diagram jump. */
  jumpTarget: ReviewJumpTarget | null;

  /**
   * Call when a file-modifying tool call is detected for a thread. `checkouts`:
   * the folders that changed, when known: their other views are dirty too.
   */
  notifyDirty: (threadId: string, checkouts?: readonly string[]) => void;

  /** Set or clear the generating flag for a specific draft. */
  setGeneratingCommitMsg: (id: string, value: boolean) => void;

  setJumpTarget: (target: ReviewJumpTarget | null) => void;
}

export const useReviewPaneStore = create<ReviewPaneState>((set) => ({
  dirtySignal: 0,
  dirtyThreadId: null,
  dirtyCheckouts: [],
  generatingCommitMsg: {},
  jumpTarget: null,

  notifyDirty: (id, checkouts = []) => {
    // A pane with no thread open signals with its project's id.
    checkoutMayHaveChanged({ threadId: id, projectModeId: null });
    if (!readThreadRow(id)) checkoutMayHaveChanged({ threadId: undefined, projectModeId: id });
    for (const key of checkouts) checkoutChanged(key);
    set((s) => ({
      dirtySignal: s.dirtySignal + 1,
      dirtyThreadId: id,
      dirtyCheckouts: checkouts,
    }));
  },

  setGeneratingCommitMsg: (id, value) =>
    set((s) => {
      if (value) {
        return { generatingCommitMsg: { ...s.generatingCommitMsg, [id]: true } };
      }
      const { [id]: _, ...rest } = s.generatingCommitMsg;
      return { generatingCommitMsg: rest };
    }),

  setJumpTarget: (target) => set({ jumpTarget: target }),
}));
