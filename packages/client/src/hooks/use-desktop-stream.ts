import type { DesktopStreamSource } from '@funny/shared';
import { useEffect, useRef, useState } from 'react';

import { useProfile } from '@/data/profile/hooks';
import { systemApi } from '@/lib/api/system';
import { createClientLogger } from '@/lib/client-logger';
import { desktopStreamVideo } from '@/lib/realtime/desktop-stream-frames';
import { canDecodeStreamVideo } from '@/lib/realtime/stream-video';
import { useDesktopPanelStore } from '@/stores/desktop-panel-store';
import { useStreamQuality, useStreamQualityStore } from '@/stores/stream-quality-store';

const log = createClientLogger('desktop-stream');

/** Whether the panel may show the live stream, its start / stop switch, and what it shows. */
export interface DesktopStreamControl {
  allowed: boolean;
  paused: boolean;
  setPaused: (paused: boolean) => void;
  /** The whole screen or one window the user picks on the desktop. */
  source: DesktopStreamSource;
  /** The app whose window the live view follows (the agent's), or null. */
  app: string | null;
  /** Switch what the live view shows; a running stream restarts with it. */
  setSource: (source: DesktopStreamSource) => void;
  /** Ask the desktop for another window (a running window stream only). */
  pickWindow: () => void;
}
/** Under the runner's 45 s keepalive, so a live stream never lapses while the panel is open. */
const RENEW_MS = 15_000;

/** Start or renew the stream with the source and quality the panel shows now; `pick` asks for the window again. */
function requestStream(pick = false): void {
  const { streamSource: source, streamApp } = useDesktopPanelStore.getState();
  const app = source === 'window' && streamApp ? streamApp : undefined;
  const quality = useStreamQualityStore.getState().quality.desktop;
  void systemApi
    .desktopStream('start', { video: canDecodeStreamVideo(), quality, source, pick, app })
    .match(
      (answer) => {
        if (answer.state === 'unavailable') {
          useDesktopPanelStore.getState().applyStreamState('unavailable', answer.reason);
        }
      },
      (error) => log.warn('desktop stream start failed', { error: error.message }),
    );
}

/**
 * Keep the live stream of the user's screen (or of one window they pick)
 * running while the Desktop panel is mounted and the user started it (the
 * panel opens with it off: the agent acts through the accessibility tree, so
 * a capture after each action shows what changed), and only when the user
 * turned on both desktop preferences. Unmounting (the panel closed) stops it;
 * a tab closed without unmounting stops within the runner's keepalive.
 */
export function useDesktopStream(): DesktopStreamControl {
  const profile = useProfile();
  const allowed = Boolean(profile?.desktopToolsEnabled && profile.desktopFramesEnabled);
  const [paused, setPaused] = useState(true);
  const source = useDesktopPanelStore((state) => state.streamSource);
  const app = useDesktopPanelStore((state) => state.streamApp);
  const active = allowed && !paused;

  const quality = useStreamQuality('desktop');
  // The agent moved to another app: a running live view follows its window.
  useEffect(() => {
    if (active && app) requestStream();
  }, [active, app]);

  // Another quality: the runner restarts a running stream with it.
  const sentQuality = useRef(quality);
  useEffect(() => {
    const changed = sentQuality.current !== quality;
    sentQuality.current = quality;
    if (active && changed) requestStream();
  }, [active, quality]);

  useEffect(() => {
    if (!active) return;
    requestStream();
    const timer = setInterval(() => requestStream(), RENEW_MS);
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

  const setSource = (next: DesktopStreamSource) => {
    if (next === useDesktopPanelStore.getState().streamSource) return;
    useDesktopPanelStore.getState().setStreamSource(next);
    // The runner restarts a running stream when its source changes.
    if (active) requestStream();
  };

  const pickWindow = () => {
    if (!active || source !== 'window') return;
    // Picking another window stops following the agent's app.
    useDesktopPanelStore.getState().setStreamSource('window');
    requestStream(true);
  };

  return { allowed, paused, setPaused, source, app, setSource, pickWindow };
}
