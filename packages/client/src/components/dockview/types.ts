import type { ReactNode } from 'react';

import type { SideDockId } from './layout-ids';

/** A single tab inside the right-pane group (fixed set — not closeable). */
export type RightTabSpec = {
  id: string;
  title: string;
  content: ReactNode;
};

/** A single tab inside the bottom group (e.g. one terminal). User-closeable
 *  via dockview's native tab X. */
export type BottomTabSpec = {
  id: string;
  title: string;
  content: ReactNode;
};

/** A side dock (Desktop, Files, Factory lanes): one panel with its own tab, beside the center. */
export type SideDockSpec = {
  id: SideDockId;
  title: string;
  content: ReactNode;
  open: boolean;
  /** Fires when the user clicks the dock's native X. */
  onClose?: () => void;
};
