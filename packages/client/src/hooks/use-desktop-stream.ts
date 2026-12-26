import type { DesktopStreamSource } from '@funny/shared';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { useProfile } from '@/data/profile/hooks';
import { type SandboxDesktop, useSandboxDesktop } from '@/data/runner/hooks';
import { systemApi } from '@/lib/api/system';
import { createClientLogger } from '@/lib/client-logger';
import { desktopStreamVideo } from '@/lib/realtime/desktop-stream-frames';
import { canDecodeStreamVideo } from '@/lib/realtime/stream-video';
import { isDesktopShown, useDesktopPanelStore } from '@/stores/desktop-panel-store';
import { useStreamQuality, useStreamQualityStore } from '@/stores/stream-quality-store';

const log = createClientLogger('desktop-stream');

/** Whether the panel may show the live stream, its start / stop switch, and what it shows. */
export interface DesktopStreamControl {
  allowed: boolean;
  /** The sandbox whose desktop this is, or null for the user's own computer. */
  sandbox: SandboxDesktop | null;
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

/** Ask for a stream; an answer that it has none, or a sandbox that does not answer, shows on the panel. */
function startStream(
  sandboxThreadId: string | null,
  options: Parameters<typeof systemApi.desktopStream>[1],
): void {
  const unavailable = (reason: string | undefined) => {
    if (!isDesktopShown(sandboxThreadId)) return;
    useDesktopPanelStore.getState().applyStreamState('unavailable', reason);
    desktopStreamVideo.reset();
  };
  void systemApi.desktopStream('start', options).match(
    (answer) => {
      if (answer.state === 'unavailable') unavailable(answer.reason);
    },
    (error) => {
      log.warn('desktop stream start failed', { error: error.message });
      // The user's own runner may only have missed one renewal; a sandbox went to sleep.
      if (sandboxThreadId) unavailable(undefined);
    },
  );
}

/**
 * Start or renew the stream with the source and quality the panel shows now;
 * `pick` asks for the window again. A sandbox shows its whole screen: nobody
 * sits in front of it to pick a window.
 */
function requestStream(sandboxThreadId: string | null, pick = false): void {
  const video = canDecodeStreamVideo();
  const quality = useStreamQualityStore.getState().quality.desktop;
  if (sandboxThreadId) {
    startStream(sandboxThreadId, { video, quality, threadId: sandboxThreadId });
    return;
  }
  const { streamSource: source, streamApp } = useDesktopPanelStore.getState();
  const app = source === 'window' && streamApp ? streamApp : undefined;
  startStream(null, { video, quality, source, pick, app });
}

/** Stop the stream of the desktop the panel leaves. */
function stopStream(sandboxThreadId: string | null): void {
  const stopped = sandboxThreadId
    ? systemApi.desktopStream('stop', { threadId: sandboxThreadId })
    : systemApi.desktopStream('stop');
  void stopped.match(
    () => {},
    (error) => log.warn('desktop stream stop failed', { error: error.message }),
  );
  if (isDesktopShown(sandboxThreadId)) useDesktopPanelStore.getState().applyStreamState('stopped');
  desktopStreamVideo.reset();
}

/** Whether the panel may stream: a sandbox that has a desktop, or both preferences for the user's own. */
function useStreamAllowed(sandbox: SandboxDesktop | null): boolean {
  const profile = useProfile();
  if (sandbox) return sandbox === 'available';
  return Boolean(profile?.desktopToolsEnabled && profile.desktopFramesEnabled);
}

/** While `active`: start the stream, renew it, follow the app and the quality, and stop it at the end. */
function useRunningStream(
  active: boolean,
  app: string | null,
  sandboxThreadId: string | null,
): void {
  const quality = useStreamQuality('desktop');
  // The agent moved to another app: a running live view follows its window.
  useEffect(() => {
    if (active && app) requestStream(sandboxThreadId);
  }, [active, app, sandboxThreadId]);

  // Another quality: the runner restarts a running stream with it.
  const sentQuality = useRef(quality);
  useEffect(() => {
    const changed = sentQuality.current !== quality;
    sentQuality.current = quality;
    if (active && changed) requestStream(sandboxThreadId);
  }, [active, quality, sandboxThreadId]);

  useEffect(() => {
    if (!active) return;
    requestStream(sandboxThreadId);
    const timer = setInterval(() => requestStream(sandboxThreadId), RENEW_MS);
    return () => {
      clearInterval(timer);
      stopStream(sandboxThreadId);
    };
  }, [active, sandboxThreadId]);
}

/**
 * Keep the live stream of the user's screen (or of one window they pick)
 * running while the Desktop panel is mounted and the user started it (the
 * panel opens with it off: the agent acts through the accessibility tree, so
 * a capture after each action shows what changed), and only when the user
 * turned on both desktop preferences. Unmounting (the panel closed) stops it;
 * a tab closed without unmounting stops within the runner's keepalive.
 *
 * With a sandbox thread the stream is of that sandbox's desktop, asked of the
 * sandbox alone, and the preferences (about the user's own computer) do not
 * apply. The caller mounts one per desktop (`key`), so a change of desktop
 * stops the stream of the one before and starts with the live view off.
 */
export function useDesktopStream(sandboxThreadId: string | null = null): DesktopStreamControl {
  const sandboxDesktop = useSandboxDesktop(sandboxThreadId);
  const sandbox = sandboxThreadId ? sandboxDesktop : null;
  const allowed = useStreamAllowed(sandbox);
  useLayoutEffect(() => {
    useDesktopPanelStore.getState().showDesktop(sandboxThreadId);
  }, [sandboxThreadId]);
  const [paused, setPaused] = useState(true);
  const ownSource = useDesktopPanelStore((state) => state.streamSource);
  const ownApp = useDesktopPanelStore((state) => state.streamApp);
  const source = sandboxThreadId ? 'screen' : ownSource;
  const app = sandboxThreadId ? null : ownApp;
  const active = allowed && !paused;

  useRunningStream(active, app, sandboxThreadId);

  const setSource = (next: DesktopStreamSource) => {
    if (next === useDesktopPanelStore.getState().streamSource) return;
    useDesktopPanelStore.getState().setStreamSource(next);
    // The runner restarts a running stream when its source changes.
    if (active) requestStream(sandboxThreadId);
  };

  const pickWindow = () => {
    if (!active || source !== 'window') return;
    // Picking another window stops following the agent's app.
    useDesktopPanelStore.getState().setStreamSource('window');
    requestStream(sandboxThreadId, true);
  };

  return { allowed, sandbox, paused, setPaused, source, app, setSource, pickWindow };
}
