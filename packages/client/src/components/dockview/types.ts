import type { ReactNode } from 'react';

/** A single tab inside the bottom group (e.g. one terminal). User-closeable
 *  via dockview's native tab X. */
export type BottomTabSpec = {
  id: string;
  title: string;
  content: ReactNode;
  /** First placement: the right workbench instead of the bottom area. */
  placement?: 'right';
};
