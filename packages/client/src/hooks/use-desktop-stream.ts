import { useEffect, useState } from 'react';

import { useProfile } from '@/data/profile/hooks';
import { systemApi } from '@/lib/api/system';
import { createClientLogger } from '@/lib/client-logger';
import { canDecodeDesktopVideo, desktopStreamVideo } from '@/lib/realtime/desktop-stream-video';
import { useDesktopPanelStore } from '@/stores/desktop-panel-store';

const log = createClientLogger('desktop-stream');

/** Whether the panel may show the live stream, and its pause switch. */
export interface DesktopStreamControl {
  allowed: boolean;
  paused: boolean;
  setPaused: (paused: boolean) => void;
}
/** Under the runner's 45 s keepalive, so a live stream never lapses while the panel is open. */
const RENEW_MS = 15_000;

/**
 * Keep the live stream of the user's screen running while the Desktop panel
 * is mounted and the user asked for it (the panel opens with it off: the
 * agent acts through the accessibility tree, so a capture after each action
 * shows what changed), and only when the user turned on both desktop
 * preferences. Unmounting (the panel closed) stops it; a tab closed without
 * unmounting stops within the runner's keepalive.
 */
export function useDesktopStream(): DesktopStreamControl {
  const profile = useProfile();
  const allowed = Boolean(profile?.desktopToolsEnabled && profile.desktopFramesEnabled);
  const [paused, setPaused] = useState(true);
  const active = allowed && !paused;

  useEffect(() => {
    if (!active) return;
    const start = () =>
      void systemApi.desktopStream('start', canDecodeDesktopVideo()).match(
        (answer) => {
          if (answer.state === 'unavailable') {
            useDesktopPanelStore.getState().applyStreamState('unavailable', answer.reason);
          }
        },
        (error) => log.warn('desktop stream start failed', { error: error.message }),
      );
    start();
    const timer = setInterval(start, RENEW_MS);
    return () => {
      clearInterval(timer);
      void systemApi.desktopStream('stop').match(
        () => {},
        (error) => log.warn('desktop stream stop failed', { error: error.message }),
      );
      useDesktopPanelStore.getState().applyStreamState('stopped');
      desktopStreamVideo.reset();
    };
  }, [active]);

  return { allowed, paused, setPaused };
}
