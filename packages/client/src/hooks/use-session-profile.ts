import { useTheme } from 'next-themes';
import { useEffect, useState } from 'react';

import { loadProfile } from '@/data/profile/queries';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';

import { useStableCallback } from './use-stable-callback';

const SETUP_COMPLETED_KEY = 'funny:setupCompleted';
const MAX_RETRIES = 3;

/**
 * Loads the signed-in user's profile once the session is known and applies it:
 * setup status, settings and theme, in a single request. Retries on failure so
 * a slow server start doesn't force the user back through the setup wizard.
 *
 * `setupCompleted` is null until it is known.
 */
export function useSessionProfile(enabled: boolean) {
  const initializeFromProfile = useSettingsStore((s) => s.initializeFromProfile);
  const { setTheme } = useTheme();
  // next-themes makes a new `setTheme` on every theme change. As a dependency it
  // would run the effect again and put the loaded profile's theme back over the
  // one just picked; two open windows then undid each other's theme in a loop.
  const applyTheme = useStableCallback(setTheme);
  const [setupCompleted, setSetupCompleted] = useState<boolean | null>(() => {
    // Use cached value so a backend restart doesn't flash the setup wizard
    return localStorage.getItem(SETUP_COMPLETED_KEY) === 'true' ? true : null;
  });

  // The cleanup clears the retry timeout, and cancelled gates both pending promise continuations.
  // react-doctor-disable-next-line effect-needs-cleanup
  useEffect(() => {
    if (!enabled) return;

    let retries = 0;
    let retryTimeout: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;

    const fetchProfile = () => {
      loadProfile().then(
        (profile) => {
          if (cancelled) return;
          const completed = profile.setupCompleted ?? false;
          setSetupCompleted(completed);
          if (completed) {
            localStorage.setItem(SETUP_COMPLETED_KEY, 'true');
          } else {
            localStorage.removeItem(SETUP_COMPLETED_KEY);
          }
          initializeFromProfile(profile);
          if (profile.theme) {
            applyTheme(profile.theme);
          }
        },
        () => {
          if (cancelled) return;
          if (retries < MAX_RETRIES) {
            // Server might still be starting — retry with backoff
            retries += 1;
            retryTimeout = setTimeout(fetchProfile, retries * 1000);
            return;
          }
          // The request layer does not auto-logout on initial profile 401.
          // Re-check Better Auth session; if the cookie never stuck, this clears
          // isAuthenticated and returns to login with a real cause.
          void useAuthStore
            .getState()
            .initialize()
            .then(() => {
              if (cancelled) return;
              if (!useAuthStore.getState().isAuthenticated) return;
              setSetupCompleted((current) => current ?? false);
            });
        },
      );
    };

    fetchProfile();

    return () => {
      cancelled = true;
      if (retryTimeout !== undefined) clearTimeout(retryTimeout);
    };
  }, [enabled, initializeFromProfile, applyTheme]);

  return { setupCompleted, setSetupCompleted };
}
