import type { DesktopCapability } from '@funny/client-core';
import { useEffect, useRef, useState } from 'react';

import { useHasBrowserOverlayCover } from '@/lib/browser-overlay-registry';

export interface NativeBrowserViewportProps {
  desktop: DesktopCapability;
  targetId: string;
  /** True when annotation/inspect/test-id tools are active on the panel. */
  toolsCovering: boolean;
}

/**
 * Native embedded browser presentation inside the hosting Electron desktop app.
 *
 * Places the live `WebContentsView` over this placeholder via `ResizeObserver`
 * and `desktop.browser.setBounds`. Whenever a client overlay (Radix/Base UI
 * portal, toast, or annotation tool) covers the area, captures a still PNG
 * frame, draws it in the placeholder, and hides the native view with
 * `setBounds(null)` so HTML overlays remain visible and interactive above it.
 */
export function NativeBrowserViewport({
  desktop,
  targetId,
  toolsCovering,
}: NativeBrowserViewportProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const hasPortalCover = useHasBrowserOverlayCover();
  const covered = hasPortalCover || toolsCovering;
  const [stillDataUrl, setStillDataUrl] = useState<string | null>(null);

  // Sync live native tab bounds whenever visible and uncovered.
  useEffect(() => {
    if (covered) return;
    const el = hostRef.current;
    if (!el) return;

    setStillDataUrl(null);
    let rafId: number | null = null;
    let disposed = false;

    const pushBounds = () => {
      rafId = null;
      if (disposed || !hostRef.current) return;
      const rect = hostRef.current.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        void desktop.browser.setBounds(targetId, null).catch(() => {});
        return;
      }
      void desktop.browser
        .setBounds(targetId, {
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height,
        })
        .catch(() => {});
    };

    const schedule = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(pushBounds);
    };

    pushBounds();

    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    observer?.observe(el);
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);

    return () => {
      disposed = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
    };
  }, [covered, desktop, targetId]);

  // Freeze to a still image and hide the native view while covered by overlays/tools.
  useEffect(() => {
    if (!covered) return;
    let cancelled = false;
    void (async () => {
      const still = await desktop.browser.captureStill(targetId).catch(() => null);
      if (!cancelled && still) {
        setStillDataUrl(still);
      }
      if (!cancelled) {
        await desktop.browser.setBounds(targetId, null).catch(() => {});
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [covered, desktop, targetId]);

  // Always hide the native tab when unmounting or switching targets.
  useEffect(() => {
    return () => {
      void desktop.browser.setBounds(targetId, null).catch(() => {});
    };
  }, [desktop, targetId]);

  return (
    <div
      ref={hostRef}
      data-testid="browser-panel-native-placeholder"
      data-native-covered={covered ? 'true' : 'false'}
      className="bg-background relative h-full w-full overflow-hidden"
    >
      {covered && stillDataUrl && (
        <img
          src={stillDataUrl}
          alt="Frozen embedded browser view"
          data-testid="browser-panel-native-still"
          className="pointer-events-none h-full w-full object-fill select-none"
          draggable={false}
        />
      )}
    </div>
  );
}
