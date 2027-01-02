import type { PulseCounts } from '@funny/shared/contracts/pulse';
import { create } from 'zustand';

const EMPTY_COUNTS: PulseCounts = {
  total: 0,
  unread: 0,
  threads: 0,
  factory: 0,
  automations: 0,
  workflows: 0,
};

interface PulseStoreState {
  counts: PulseCounts;
  /** Bumped on every `pulse:updated` Socket.IO event so open views refresh immediately. */
  version: number;
  setCounts: (counts: PulseCounts) => void;
  reset: () => void;
}

export const usePulseStore = create<PulseStoreState>((set) => ({
  counts: EMPTY_COUNTS,
  version: 0,
  setCounts: (counts) => set((s) => ({ counts, version: s.version + 1 })),
  reset: () => set({ counts: EMPTY_COUNTS, version: 0 }),
}));
