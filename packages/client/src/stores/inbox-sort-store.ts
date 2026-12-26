import { createRememberedSort } from './remembered-sort';

/** The inbox list's order: by when the run arrived, or by its automation's name. */
export type InboxSort = 'newest' | 'oldest' | 'automation';

/** How the automation inbox is sorted, remembered on the device. */
export const useInboxSortStore = createRememberedSort<InboxSort>('funny:inbox-sort', [
  'newest',
  'oldest',
  'automation',
]);
