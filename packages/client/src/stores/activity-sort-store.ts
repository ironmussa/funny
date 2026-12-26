import type { ActivitySort } from '@/data/threads/views';

import { createRememberedSort } from './remembered-sort';

/** How the thread list's Activity section is sorted, remembered on the device. */
export const useActivitySortStore = createRememberedSort<ActivitySort>('funny:activity-sort', [
  'activity',
  'created',
  'title',
]);
