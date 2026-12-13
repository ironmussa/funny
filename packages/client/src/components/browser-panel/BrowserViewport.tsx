import { useEffect, useRef } from 'react';

import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { browserSessionClient } from '@/lib/browser-session-client';
import { cn } from '@/lib/utils';
import { clientComposition } from '@/platform/client-composition';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';

import { AgentActionEffects } from './AgentActionEffects';
import { AgentPointer } from './AgentPointer';
import { BrowserSessionCanvas } from './BrowserSessionCanvas';
import { InspectOverlay } from './InspectOverlay';
import { NativeBrowserViewport } from './NativeBrowserViewport';
import { TestIdOverlay } from './TestIdOverlay';
import { DrawTool } from './tools/DrawTool';
import { PinTool } from './tools/PinTool';
import { RegionTool } from './tools/RegionTool';

// CDP modifiers bitmask: 1=Alt, 2=Ctrl, 4=Meta, 8=Shift
const buildModifiers = (event: React.KeyboardEvent | React.MouseEvent): number =>
  (event.altKey ? 1 : 0) |
  (event.ctrlKey ? 2 : 0) |
  (event.metaKey ? 4 : 0) |
  (event.shiftKey ? 8 : 0);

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

function useNativeEmbeddedTarget() {
  const sessionHost = useBrowserPanelStore((s) => s.sessionHost);
  const sessionDesktopInstanceId = useBrowserPanelStore((s) => s.sessionDesktopInstanceId);
  const sessionTargetId = useBrowserPanelStore((s) => s.sessionTargetId);
  const preferStreamed = useBrowserPanelStore((s) => s.preferStreamed);
  const tool = useBrowserPanelStore((s) => s.tool);
  const inspectActive = useBrowserPanelStore((s) => s.inspectActive);
  const showTestIds = useBrowserPanelStore((s) => s.showTestIds);
  const desktop = clientComposition.platform.desktop;
  if (
    !desktop ||
    preferStreamed ||
    sessionHost !== 'embedded' ||
    !sessionTargetId ||
    sessionDesktopInstanceId !== desktop.instanceId
  ) {
    return null;
  }
  return {
    desktop,
    targetId: sessionTargetId,
    toolsCovering: tool !== 'browse' || inspectActive || showTestIds,
  };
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

function ActiveBrowserViewport() {
  const userControls = useBrowserPanelStore((s) => !s.sessionThreadId || s.controller === 'user');
  const tool = useBrowserPanelStore((s) => s.tool);
  const overlaysVisible = useBrowserPanelStore((s) => s.overlaysVisible);
  const sessionId = useBrowserPanelStore((s) => s.sessionId);
  const viewport = useBrowserPanelStore((s) => s.viewport);
  const inspectActive = useBrowserPanelStore((s) => s.inspectActive);
  // Only a live session has a pointer; a disconnected one keeps its last spot.
  const sessionLive = useBrowserPanelStore((s) => s.sessionStatus === 'ready');
  const nativeTarget = useNativeEmbeddedTarget();

  const overlayRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const showAnnotations = userControls && overlaysVisible;
  const canForwardInput = acceptsBrowserInput(
    tool,
    inspectActive,
    sessionId,
    Boolean(nativeTarget),
  );
  const inputHandlers = useBrowserInputHandlers(
    canvasRef,
    viewport,
    sessionId,
    canForwardInput,
    userControls,
  );

  return (
    // Fits the container at the page's own aspect ratio, whatever the panel's
    // shape: the width is the smaller of the full width and the width the full
    // height allows. (`w-full` + `max-h-full` stretched the page once the panel
    // was wider than the page: the height was capped, the width was not.)
    <div
      className="relative aspect-[var(--browser-viewport-aspect)] w-[min(100cqw,calc(100cqh*var(--browser-viewport-ratio)))]"
      style={{
        '--browser-viewport-aspect': `${viewport.width} / ${viewport.height}`,
        '--browser-viewport-ratio': viewport.width / viewport.height,
      }}
    >
      <div className="absolute inset-0">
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
        className={cn(
          'absolute inset-0 select-none focus:outline-hidden',
          canForwardInput ? 'pointer-events-auto' : 'pointer-events-none',
        )}
        onMouseDown={inputHandlers.onBrowseMouseDownWithFocus}
        onMouseUp={inputHandlers.onBrowseMouseUp}
        onMouseMove={inputHandlers.onBrowseMouseMove}
        onWheel={inputHandlers.onBrowseWheel}
        onKeyDown={inputHandlers.onBrowseKeyDown}
        onKeyUp={inputHandlers.onBrowseKeyUp}
        onContextMenu={inputHandlers.onBrowseContextMenu}
        onDragStart={(e) => e.preventDefault()}
      >
        <BrowserAnnotations
          overlayRef={overlayRef}
          canvasRef={canvasRef}
          showAnnotations={showAnnotations}
          tool={tool}
        />
      </div>

      {!userControls && sessionLive && sessionId && (
        <>
          <AgentActionEffects sessionId={sessionId} viewport={viewport} />
          <AgentPointer sessionId={sessionId} viewport={viewport} />
        </>
      )}
    </div>
  );
}

function DisconnectedBrowser() {
  const sessionError = useBrowserPanelStore((s) => s.sessionError);
  const loadedUrl = useBrowserPanelStore((s) => s.loadedUrl);
  const openBrowserSession = useBrowserPanelStore((s) => s.openBrowserSession);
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
        onClick={() => {
          if (loadedUrl) void openBrowserSession(loadedUrl);
        }}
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
  showAnnotations,
  tool,
}: {
  overlayRef: React.RefObject<HTMLDivElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  showAnnotations: boolean;
  tool: string;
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
      />
      <RegionTool overlayRef={overlayRef} isActive={showAnnotations && tool === 'region'} />
      <DrawTool overlayRef={overlayRef} isActive={showAnnotations && tool === 'draw'} />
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
    browserSessionClient.input(sessionId!, {
      kind: 'keyUp',
      key: e.key,
      code: e.code,
      modifiers: buildModifiers(e),
      keyCode: e.keyCode,
      location: e.location,
    });
  };

  // mouseDown also focuses the overlay so the keyboard listeners attach.
  const onBrowseMouseDownWithFocus = (e: React.MouseEvent<HTMLDivElement>) => {
    if (canForwardInput) {
      e.currentTarget.focus();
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
