import { systemApi } from '@/lib/api/system';
import { createClientLogger } from '@/lib/client-logger';

import { useDesktopPanelStore } from './desktop-panel-store';

const log = createClientLogger('desktop-panel');

/**
 * Ask the runner which threads used the desktop. Realtime events are not
 * replayed after a reload or a reconnect, so without this the sidebar shows
 * no desktop marks until each thread's agent acts again.
 */
export async function loadDesktopThreads(): Promise<void> {
  const result = await systemApi.desktopThreads();
  if (result.isErr()) {
    log.warn('could not load threads that used the desktop', { error: result.error.message });
    return;
  }
  useDesktopPanelStore.getState().replaceUsedBy(result.value.threadIds);
}
