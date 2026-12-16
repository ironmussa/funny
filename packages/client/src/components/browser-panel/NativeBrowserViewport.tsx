import type { DesktopCapability } from '@funny/client-core';
import { useEffect, useRef, useState } from 'react';

import { useHasBrowserOverlayCover } from '@/lib/browser-overlay-registry';
import { nativeDeviceBox } from '@/lib/native-device-box';
import { cn } from '@/lib/utils';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';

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
 *
 * The user's clicks, keys and scrolls in the native view never reach the
 * panel's own input handlers, so the desktop app reports them
 * (`desktop.browser.onUserInput`) and the panel takes the page from the agent,
 * as a click in the streamed view does.
 */
function createViewportResizeSync() {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastW = 0;
  let lastH = 0;
  let disposed = false;

  return {
    sync(rawW: number, rawH: number) {
      const w = Math.max(200, Math.min(3840, Math.round(rawW)));
      const h = Math.max(200, Math.min(2160, Math.round(rawH)));
      if (Math.abs(w - lastW) < 2 && Math.abs(h - lastH) < 2) return;
      const run = () => {
        if (disposed) return;
        lastW = w;
        lastH = h;
        const { viewport, resizeViewport } = useBrowserPanelStore.getState();
        if (viewport.width === w && viewport.height === h) return;
        void resizeViewport(w, h);
      };
      if (timer) clearTimeout(timer);
      if (lastW === 0) {
        run();
      } else {
        timer = setTimeout(run, 120);
      }
    },
    dispose() {
      disposed = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}

/**
 * Sets the tab's page zoom when it changes (a device size scaled down to fit
 * the panel, or 1). An older desktop build has no zoom: the tab then shows the
 * device at the fitted size without scaling the page.
 */
function createZoomSync(desktop: DesktopCapability, targetId: string) {
  // The first sync always sends: back to a filled panel, the page returns to 100%.
  let last = Number.NaN;
  return {
    sync(zoom: number) {
      if (zoom === last || !desktop.browser.setZoom) return;
      last = zoom;
      void desktop.browser.setZoom(targetId, zoom).catch(() => {});
    },
  };
}

export function NativeBrowserViewport({
  desktop,
  targetId,
  toolsCovering,
}: NativeBrowserViewportProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const hasPortalCover = useHasBrowserOverlayCover();
  const covered = hasPortalCover || toolsCovering;
  const [stillDataUrl, setStillDataUrl] = useState<string | null>(null);
  const device = useBrowserPanelStore((s) => s.nativeDevice);
  const deviceWidth = device?.width ?? 0;
  const deviceHeight = device?.height ?? 0;

  // Sync live native tab bounds whenever visible and uncovered.
  useEffect(() => {
    if (covered) return;
    const el = hostRef.current;
    if (!el) return;

    let rafId: number | null = null;
    let disposed = false;
    const resizeSync = createViewportResizeSync();
    const zoomSync = createZoomSync(desktop, targetId);

    const pushBounds = () => {
      rafId = null;
      if (disposed || !hostRef.current) return;
      const rect = hostRef.current.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        void desktop.browser.setBounds(targetId, null).catch(() => {});
        return;
      }
      // A device size sits centered at that size, scaled down to fit; else the tab fills the panel.
      const box = deviceWidth
        ? nativeDeviceBox(rect, { width: deviceWidth, height: deviceHeight })
        : { x: rect.left, y: rect.top, width: rect.width, height: rect.height, zoom: 1 };
      zoomSync.sync(box.zoom);
      void desktop.browser
        .setBounds(targetId, { x: box.x, y: box.y, width: box.width, height: box.height })
        .catch(() => {});
      resizeSync.sync(box.width, box.height);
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
      resizeSync.dispose();
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
    };
  }, [covered, desktop, targetId, deviceWidth, deviceHeight]);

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

  // The user driving the native page takes it from the agent.
  useEffect(() => {
    return desktop.browser.onUserInput?.((inputTargetId) => {
      if (inputTargetId !== targetId) return;
      const { controller, setUserControl } = useBrowserPanelStore.getState();
      if (controller !== 'user') void setUserControl(true);
    });
  }, [desktop, targetId]);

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
          className={cn(
            'pointer-events-none h-full w-full select-none',
            device ? 'object-contain' : 'object-fill',
          )}
          draggable={false}
        />
      )}
    </div>
  );
}
