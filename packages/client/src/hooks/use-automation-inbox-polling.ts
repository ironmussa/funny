import { useEffect } from 'react';

import { loadInbox } from '@/data/automations/loaders';
import { useAuthStore } from '@/stores/auth-store';

/**
 * How often the whole inbox is read again while the tab is shown. The inbox is
 * kept current by the `automation:run_*` events and by the resync after a
 * reconnect, so this is only a net under them: it downloads every run with its
 * automation and thread (about 100 KB), which is why it is not every minute.
 */
export const INBOX_POLL_MS = 5 * 60_000;
const MAX_POLL_MS = 20 * 60_000;
/** A tab shown again reads the inbox at once when its last read is older than this. */
export const INBOX_REFRESH_ON_SHOW_MS = 60_000;

/**
 * Loads the automation inbox when the user signs in and reads it again from
 * time to time while the tab is shown, so the sidebar's inbox badge stays
 * right. A hidden tab does not poll; it catches up when it is shown again.
 * Mounted once, by the app shell: the sidebar itself is unmounted under
 * full-screen views such as settings.
 */
export function useAutomationInboxPolling() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  // The cleanup clears the timer and removes the listener; cancelled prevents an in-flight poll reschedule.
  // react-doctor-disable-next-line effect-needs-cleanup
  useEffect(() => {
    if (!isAuthenticated) return;

    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    let polling = false;
    let lastPollAt = 0;

    const stop = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
    const schedule = () => {
      stop();
      if (cancelled || document.visibilityState === 'hidden') return;
      // Exponential backoff after failures: 5, 10, 20 min.
      const delay = Math.min(INBOX_POLL_MS * 2 ** failures, MAX_POLL_MS);
      timer = setTimeout(poll, delay);
    };
    const poll = async () => {
      if (polling) return;
      polling = true;
      lastPollAt = Date.now();
      const result = await loadInbox();
      polling = false;
      failures = result.isOk() ? 0 : failures + 1; // reset on success
      schedule();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        stop();
      } else if (Date.now() - lastPollAt >= INBOX_REFRESH_ON_SHOW_MS) {
        void poll();
      } else {
        schedule();
      }
    };

    void poll();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      cancelled = true;
      stop();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [isAuthenticated]);
}
