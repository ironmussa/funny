import { useEffect, useRef } from 'react';

import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { toast } from '@/components/ui/toast';
import { browserSessionClient } from '@/lib/browser-session-client';
import { cn } from '@/lib/utils';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { MIN_BROWSER_ZOOM, useBrowserZoomStore } from '@/stores/browser-zoom-store';

import { BrowserSessionCanvas } from './BrowserSessionCanvas';
import { InspectOverlay } from './InspectOverlay';
import { NativeBrowserViewport } from './NativeBrowserViewport';
import { TestIdOverlay } from './TestIdOverlay';
import { DrawTool } from './tools/DrawTool';
import { PinTool } from './tools/PinTool';
import { RegionTool } from './tools/RegionTool';
import { useNativeEmbeddedTarget } from './use-native-embedded-target';
import { useViewportZoom } from './use-viewport-zoom';

// CDP modifiers bitmask: 1=Alt, 2=Ctrl, 4=Meta, 8=Shift
const buildModifiers = (event: React.KeyboardEvent | React.MouseEvent): number =>
  (event.altKey ? 1 : 0) |
  (event.ctrlKey ? 2 : 0) |
  (event.metaKey ? 4 : 0) |
  (event.shiftKey ? 8 : 0);

/** Longest text one paste sends: it must fit in one realtime message (2 MiB). */
const MAX_PASTE_CHARS = 500_000;

/** Ctrl+V / Cmd+V (with or without Shift) or Shift+Insert. By `keyCode`, which follows the layout. */
const isPasteShortcut = (e: React.KeyboardEvent): boolean =>
  e.keyCode === 86
    ? (e.ctrlKey || e.metaKey) && !e.altKey
    : e.keyCode === 45 && e.shiftKey && !e.ctrlKey;

export function BrowserViewport() {
  const sessionId = useBrowserPanelStore((s) => s.sessionId);
  const loadedUrl = useBrowserPanelStore((s) => s.loadedUrl);
  const setLoadError = useBrowserPanelStore((s) => s.setLoadError);
  const hasMessage = useBrowserPanelStore((s) => !!(s.loadError ?? s.sessionError));
  // Heartbeat: keep the runner session alive while the viewport is mounted.
  // The runner reaps sessions idle for >90s (see HEARTBEAT_TIMEOUT_MS in
  // browser-session-manager.ts).
  useEffect(() => {
    if (!sessionId) return;
    browserSessionClient.heartbeat(sessionId);
    const id = setInterval(() => browserSessionClient.heartbeat(sessionId), 30_000);
    return () => clearInterval(id);
  }, [sessionId]);

  // Clear any previous load error when URL changes (CDP surfaces its own errors
  // via sessionStatus / sessionError).
  useEffect(() => {
    setLoadError(null);
  }, [loadedUrl, setLoadError]);

  return (
    // A size container: the viewport below fits itself in it with `cqw` / `cqh`.
    <div className="bg-background [container-type:size] relative flex h-full w-full items-center justify-center p-2">
      {sessionId ? (
        <ActiveBrowserViewport />
      ) : (
        <EmptyState
          fill={false}
          testId="browser-panel-empty"
          title={loadedUrl || hasMessage ? null : 'Paste a URL above to start.'}
        />
      )}
      <BrowserSessionStatus />
    </div>
  );
}

function BrowserViewportSurface({
  canvasRef,
  nativeTarget,
}: {
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  nativeTarget: ReturnType<typeof useNativeEmbeddedTarget>;
}) {
  if (!nativeTarget) return <BrowserSessionCanvas canvasRef={canvasRef} />;
  return (
    <NativeBrowserViewport
      desktop={nativeTarget.desktop}
      targetId={nativeTarget.targetId}
      toolsCovering={nativeTarget.toolsCovering}
    />
  );
}

function viewportBoxClassName(isNative: boolean): string {
  return isNative
    ? 'relative h-full w-full'
    : // Auto margins center it and, unlike centering in the parent, leave every edge reachable when zoomed.
      'relative m-auto aspect-[var(--browser-viewport-aspect)] w-[calc(min(100cqw,calc(100cqh*var(--browser-viewport-ratio)))*var(--browser-viewport-zoom))] shrink-0';
}

function scrollerClassName(zoom: number): string {
  return cn(
    'flex h-full w-full overscroll-contain',
    zoom > MIN_BROWSER_ZOOM ? 'overflow-auto' : 'overflow-hidden',
  );
}

function overlayClassName(canForwardInput: boolean): string {
  return cn(
    'absolute inset-0 select-none outline-hidden',
    canForwardInput ? 'pointer-events-auto' : 'pointer-events-none',
  );
}

function preventDrag(e: React.DragEvent): void {
  e.preventDefault();
}

function selectUserControls(s: { sessionThreadId: string | null; controller: string }): boolean {
  return !s.sessionThreadId || s.controller === 'user';
}

function useActiveBrowserViewportState() {
  const userControls = useBrowserPanelStore(selectUserControls);
  const tool = useBrowserPanelStore((s) => s.tool);
  const overlaysVisible = useBrowserPanelStore((s) => s.overlaysVisible);
  const sessionId = useBrowserPanelStore((s) => s.sessionId);
  const viewport = useBrowserPanelStore((s) => s.viewport);
  const inspectActive = useBrowserPanelStore((s) => s.inspectActive);
  const streamZoom = useBrowserZoomStore((s) => s.zoom);
  // Only a live session has a pointer; a disconnected one keeps its last spot.
  const nativeTarget = useNativeEmbeddedTarget();
  const isNative = Boolean(nativeTarget);
  const canForwardInput = acceptsBrowserInput(tool, inspectActive, sessionId, isNative);

  return {
    userControls,
    tool,
    sessionId,
    viewport,
    nativeTarget,
    isNative,
    showAnnotations: userControls && overlaysVisible,
    canForwardInput,
    // A native tab fills the panel: there is no picture to enlarge.
    zoom: isNative ? MIN_BROWSER_ZOOM : streamZoom,
  };
}

function ActiveBrowserViewport() {
  const {
    userControls,
    tool,
    sessionId,
    viewport,
    nativeTarget,
    isNative,
    showAnnotations,
    canForwardInput,
    zoom,
  } = useActiveBrowserViewportState();

  const overlayRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const inputHandlers = useBrowserInputHandlers(
    canvasRef,
    viewport,
    sessionId,
    canForwardInput,
    userControls,
  );
  const { scrollerRef, boxRef } = useViewportZoom({
    zoom,
    enabled: !isNative,
    pageScrolls: canForwardInput && userControls,
  });

  return (
    <div ref={scrollerRef} data-testid="browser-panel-scroller" className={scrollerClassName(zoom)}>
      <div
        ref={boxRef}
        className={viewportBoxClassName(isNative)}
        style={{
          '--browser-viewport-zoom': zoom,
          '--browser-viewport-aspect': `${viewport.width} / ${viewport.height}`,
          '--browser-viewport-ratio': viewport.width / viewport.height,
        }}
      >
        <div ref={pageRef} className="absolute inset-0">
          <BrowserViewportSurface canvasRef={canvasRef} nativeTarget={nativeTarget} />
        </div>

        <div
          ref={overlayRef}
          data-testid="browser-panel-overlay"
          role="application"
          aria-label="Remote browser viewport"
          // Capture-phase shortcuts (Ctrl+F) skip targets inside this.
          data-keyboard-passthrough
          tabIndex={userControls ? 0 : -1}
          // While the agent drives, a click still lands here: it takes control.
          className={overlayClassName(canForwardInput)}
          onMouseDown={inputHandlers.onBrowseMouseDownWithFocus}
          onMouseUp={inputHandlers.onBrowseMouseUp}
          onMouseMove={inputHandlers.onBrowseMouseMove}
          onWheel={inputHandlers.onBrowseWheel}
          onKeyDown={inputHandlers.onBrowseKeyDown}
          onKeyUp={inputHandlers.onBrowseKeyUp}
          onPaste={inputHandlers.onBrowsePaste}
          onContextMenu={inputHandlers.onBrowseContextMenu}
          onDragStart={preventDrag}
        >
          <BrowserAnnotations
            overlayRef={overlayRef}
            canvasRef={canvasRef}
            pageRef={pageRef}
            showAnnotations={showAnnotations}
            tool={tool}
            zoom={zoom}
          />
        </div>
      </div>
    </div>
  );
}

function DisconnectedBrowser() {
  const sessionError = useBrowserPanelStore((s) => s.sessionError);
  const reconnectBrowserSession = useBrowserPanelStore((s) => s.reconnectBrowserSession);
  return (
    <div
      data-testid="browser-panel-disconnected"
      className="bg-background/90 text-muted-foreground absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center text-sm"
    >
      <div>{sessionError ? 'The browser failed.' : 'Browser session disconnected.'}</div>
      {sessionError && (
        <pre
          data-testid="browser-panel-session-error"
          className="border-destructive/30 bg-destructive/5 text-destructive max-h-40 max-w-full overflow-auto rounded-md border p-2 text-left text-xs whitespace-pre-wrap"
        >
          {sessionError}
        </pre>
      )}
      <button
        type="button"
        data-testid="browser-panel-reconnect"
        onClick={reconnectBrowserSession}
        className="border-border bg-card text-foreground hover:bg-muted rounded-md border px-3 py-1"
      >
        Reconnect
      </button>
    </div>
  );
}

function BrowserAnnotations({
  overlayRef,
  canvasRef,
  pageRef,
  showAnnotations,
  tool,
  zoom,
}: {
  overlayRef: React.RefObject<HTMLDivElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  pageRef: React.RefObject<HTMLDivElement | null>;
  showAnnotations: boolean;
  tool: string;
  zoom: number;
}) {
  return (
    <div
      className={cn(
        'absolute inset-0',
        showAnnotations ? 'pointer-events-auto visible' : 'pointer-events-none invisible',
      )}
      aria-hidden={!showAnnotations}
    >
      <PinTool
        overlayRef={overlayRef}
        canvasRef={canvasRef}
        isActive={showAnnotations && tool === 'pin'}
        zoom={zoom}
      />
      <RegionTool
        overlayRef={overlayRef}
        isActive={showAnnotations && tool === 'region'}
        zoom={zoom}
      />
      <DrawTool pageRef={pageRef} isActive={showAnnotations && tool === 'draw'} />
      {showAnnotations && <TestIdOverlay />}
      {showAnnotations && <InspectOverlay overlayRef={overlayRef} canvasRef={canvasRef} />}
    </div>
  );
}

function useBrowserInputHandlers(
  canvasRef: React.RefObject<HTMLCanvasElement | null>,
  viewport: { width: number; height: number },
  sessionId: string | null,
  canForwardInput: boolean,
  userControls: boolean,
) {
  // A click while the agent drives takes control (the runner hands it to the
  // user on the same input); show it at once instead of waiting for the echo.
  // Moves, scrolls and keys go through only once the user has control, so
  // hovering or scrolling over the panel while watching the agent changes nothing.
  const claimControl = () => {
    if (!userControls && sessionId) {
      useBrowserPanelStore.getState().setSessionController(sessionId, 'user');
    }
  };

  // Translate canvas-relative CSS coords → CDP viewport coords (the session's
  // page viewport — 1920×1080 unless the agent resized it).
  // We measure against the CANVAS (not the overlay) because the canvas is the
  // visible content the user is aiming at — using the overlay's rect can drift
  // by a few pixels if its size doesn't exactly match the canvas (subpixel
  // rounding, double aspect-ratio constraints, letterboxing, etc.).
  const toViewportCoords = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = canvasRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return { x: 0, y: 0 };
    const scaleX = viewport.width / rect.width;
    const scaleY = viewport.height / rect.height;
    return {
      x: Math.round((e.clientX - rect.left) * scaleX),
      y: Math.round((e.clientY - rect.top) * scaleY),
    };
  };

  const onBrowseMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!canForwardInput) return;
    e.preventDefault();
    claimControl();
    const { x, y } = toViewportCoords(e);
    browserSessionClient.input(sessionId!, {
      kind: 'mouseDown',
      x,
      y,
      // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
      button: e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left',
      clickCount: e.detail || 1,
      modifiers: buildModifiers(e),
    });
  };
  const onBrowseMouseUp = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!canForwardInput) return;
    e.preventDefault();
    const { x, y } = toViewportCoords(e);
    browserSessionClient.input(sessionId!, {
      kind: 'mouseUp',
      x,
      y,
      // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
      button: e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left',
      clickCount: e.detail || 1,
      modifiers: buildModifiers(e),
    });
  };
  const onBrowseMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!canForwardInput || !userControls) return;
    const { x, y } = toViewportCoords(e);
    browserSessionClient.input(sessionId!, {
      kind: 'mouseMove',
      x,
      y,
      buttons: e.buttons,
      modifiers: buildModifiers(e),
    });
  };
  const onBrowseWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!canForwardInput || !userControls) return;
    e.preventDefault();
    const { x, y } = toViewportCoords(e);
    browserSessionClient.input(sessionId!, {
      kind: 'wheel',
      x,
      y,
      deltaX: e.deltaX,
      deltaY: e.deltaY,
    });
  };
  const onBrowseContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    if (canForwardInput) e.preventDefault();
  };

  // Keyboard: forward to runner ONLY when Browse tool is active and the
  // overlay is focused. The overlay is `tabIndex=0`; mouseDown focuses it
  // automatically so typing-after-clicking works as users expect.
  const onBrowseKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!canForwardInput || !userControls) return;
    if (isPasteShortcut(e)) {
      // Left to this browser, which then fires `paste` with the user's own
      // clipboard; the remote page's Ctrl+V would read the runner's.
      e.stopPropagation();
      return;
    }
    e.preventDefault(); // don't let the browser handle (e.g. Tab navigation in funny)
    // Keys typed into the remote page are the page's: funny's own shortcuts
    // (`?`, Ctrl+P, Alt+←…) listen on `window` and must not see them.
    e.stopPropagation();
    const printable = e.key.length === 1 && !e.ctrlKey && !e.metaKey;
    browserSessionClient.input(sessionId!, {
      kind: 'keyDown',
      key: e.key,
      code: e.code,
      text: printable ? e.key : undefined,
      modifiers: buildModifiers(e),
      keyCode: e.keyCode,
      location: e.location,
    });
  };

  const onBrowseKeyUp = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!canForwardInput || !userControls) return;
    e.preventDefault();
    e.stopPropagation();
    if (isPasteShortcut(e)) return; // its key down was not sent either
    browserSessionClient.input(sessionId!, {
      kind: 'keyUp',
      key: e.key,
      code: e.code,
      modifiers: buildModifiers(e),
      keyCode: e.keyCode,
      location: e.location,
    });
  };

  const onBrowsePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (!canForwardInput || !userControls) return;
    e.preventDefault();
    e.stopPropagation();
    const text = e.clipboardData.getData('text/plain');
    if (!text) return;
    if (text.length > MAX_PASTE_CHARS) {
      toast.error('The text is too long to paste into the browser.');
      return;
    }
    browserSessionClient.input(sessionId!, { kind: 'paste', text });
  };

  // mouseDown also focuses the overlay so the keyboard listeners attach.
  const onBrowseMouseDownWithFocus = (e: React.MouseEvent<HTMLDivElement>) => {
    if (canForwardInput) {
      // Without a scroll: a zoomed page would jump under the click before it is mapped.
      e.currentTarget.focus({ preventScroll: true });
    }
    onBrowseMouseDown(e);
  };

  return {
    onBrowseMouseDownWithFocus,
    onBrowseMouseUp,
    onBrowseMouseMove,
    onBrowseWheel,
    onBrowseKeyDown,
    onBrowseKeyUp,
    onBrowsePaste,
    onBrowseContextMenu,
  };
}

function acceptsBrowserInput(
  tool: string,
  inspectActive: boolean,
  sessionId: string | null,
  nativeEmbedded = false,
) {
  return !nativeEmbedded && tool === 'browse' && !inspectActive && !!sessionId;
}

function BrowserSessionStatus() {
  const sessionStatus = useBrowserPanelStore((s) => s.sessionStatus);
  const message = useBrowserPanelStore((s) => s.loadError ?? s.sessionError);
  const showCdpSpinner = sessionStatus === 'spawning';
  const showCdpDisconnected = sessionStatus === 'disconnected';
  // The disconnected screen shows the session error itself.
  const showMessage = !!message && !showCdpSpinner && !showCdpDisconnected;
  return (
    <>
      {showCdpSpinner && (
        <LoadingState
          testId="browser-panel-spawning"
          surface="scrim"
          className="absolute inset-0"
          label="Spawning Chrome…"
        />
      )}

      {showCdpDisconnected && <DisconnectedBrowser />}

      {showMessage && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-6">
          <div
            role="alert"
            data-testid="browser-panel-error"
            className="border-destructive/30 bg-background/95 text-destructive max-w-full rounded-md border px-3 py-2 text-center text-sm"
          >
            {message}
          </div>
        </div>
      )}
    </>
  );
}
