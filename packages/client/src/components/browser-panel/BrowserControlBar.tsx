import type { BrowserStreamQuality } from '@funny/shared';
import {
  Bot,
  Check,
  Gauge,
  Hand,
  MessageSquareWarning,
  Monitor,
  X,
  Smartphone,
  Square,
  Tablet,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { FIELD_SIZE } from '@/components/ui/control-size';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useTooltipMenu } from '@/hooks/use-tooltip-menu';
import {
  BROWSER_SESSION_DESKTOP_PRESETS,
  BROWSER_SESSION_PHONE_PRESETS,
  BROWSER_SESSION_TABLET_PRESETS,
  type BrowserViewportPreset,
} from '@/lib/browser-session-viewport';
import { cn } from '@/lib/utils';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';

import { BrowserDownloadsMenu } from './BrowserDownloadsMenu';
import { useNativeEmbeddedTarget } from './use-native-embedded-target';

/**
 * Shared-control strip for a browser session: who drives a thread-bound page
 * (agent or user; a click on the page takes it, Hand back returns it), the page audio on/off, Stop
 * (closes the session for good — closing the panel only detaches a thread
 * session), plus the pending JavaScript dialog, which freezes the page until
 * someone answers it.
 */
/**
 * The session the strip shows controls for. A thread's session is only probed
 * until the runner answers (it may not exist), so none is shown meanwhile.
 */
function shownSession(s: {
  sessionId: string | null;
  sessionThreadId: string | null;
  sessionStatus: string;
}) {
  if (s.sessionStatus === 'attaching') return { threadId: null, live: false };
  return { threadId: s.sessionThreadId, live: !!s.sessionId };
}

export function BrowserControlBar() {
  const sessionThreadId = useBrowserPanelStore((s) => shownSession(s).threadId);
  const hasSession = useBrowserPanelStore((s) => shownSession(s).live);
  const dialog = useBrowserPanelStore((s) => s.dialog);
  const takeoverRequest = useBrowserPanelStore((s) => s.takeoverRequest);
  if (!sessionThreadId && !dialog && !hasSession) return null;

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        {sessionThreadId && <ControllerToggle />}
        {hasSession && <SessionActions />}
      </div>
      {takeoverRequest && <BrowserTakeoverRequest reason={takeoverRequest} />}
      {dialog && <BrowserDialogPrompt dialog={dialog} />}
    </div>
  );
}

/**
 * The agent asked the user to take the page (a login, a CAPTCHA). Shown until
 * the user hands the page back; Dismiss answers it without taking the page,
 * and while the user drives, the X hides the note in this tab.
 */
function BrowserTakeoverRequest({ reason }: { reason: string }) {
  const userControls = useBrowserPanelStore((s) => s.controller === 'user');
  const setUserControl = useBrowserPanelStore((s) => s.setUserControl);
  const hideTakeoverRequest = useBrowserPanelStore((s) => s.hideTakeoverRequest);
  return (
    <div
      role="status"
      className="bg-muted/50 border-border flex items-start gap-1.5 rounded-md border p-2 text-xs"
      data-testid="browser-panel-takeover-request"
    >
      <Hand className="icon-sm text-muted-foreground mt-0.5 shrink-0" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="min-w-0 font-medium break-words">The agent asks you: {reason}</span>
        <span className="text-muted-foreground">
          {userControls
            ? 'Hand the page back to the agent when you are done.'
            : 'Click the page to take it; the agent waits until you hand it back.'}
        </span>
      </div>
      {!userControls && (
        <Button
          variant="ghost"
          size="xs"
          onClick={() => void setUserControl(false)}
          data-testid="browser-panel-takeover-dismiss"
        >
          Dismiss
        </Button>
      )}
      {userControls && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Hide the agent's note"
          onClick={hideTakeoverRequest}
          data-testid="browser-panel-takeover-hide"
        >
          <X />
        </Button>
      )}
    </div>
  );
}

/**
 * Who drives a thread-bound page. There is no Take over button: a click, a key
 * or a scroll on the page takes it (`browser-session/control.ts` on the
 * runner), and the chip follows. Hand back returns it to the agent.
 */
function ControllerToggle() {
  const controller = useBrowserPanelStore((s) => s.controller);
  const setUserControl = useBrowserPanelStore((s) => s.setUserControl);
  const userControls = controller === 'user';
  return (
    <div
      role="group"
      aria-label="Browser control"
      className="border-border inline-flex w-fit items-center rounded-md border"
      data-testid="browser-panel-control-bar"
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            className={cn(
              'bg-muted/50 inline-flex items-center gap-1.5 font-medium whitespace-nowrap',
              userControls ? 'rounded-l-md' : 'rounded-md',
              FIELD_SIZE.xs,
            )}
            data-testid="browser-panel-controller"
          >
            {userControls ? <Hand className="icon-xs" /> : <Bot className="icon-xs" />}
            {userControls ? 'You control' : 'Agent controls'}
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">
          {userControls
            ? 'The agent waits until you hand the page back'
            : 'Click the page to take control'}
        </TooltipContent>
      </Tooltip>
      {userControls && (
        <Button
          variant="ghost"
          size="xs"
          segment="end"
          onClick={() => void setUserControl(false)}
          data-testid="browser-panel-hand-back"
        >
          Hand back to agent
        </Button>
      )}
    </div>
  );
}

const ALL_PRESETS = [
  ...BROWSER_SESSION_DESKTOP_PRESETS,
  ...BROWSER_SESSION_PHONE_PRESETS,
  ...BROWSER_SESSION_TABLET_PRESETS,
];

/** The first preset of this size (several devices share one), or undefined for a custom size. */
function presetOfSize(width: number, height: number): BrowserViewportPreset | undefined {
  return ALL_PRESETS.find((p) => p.width === width && p.height === height);
}

function presetTestId(preset: BrowserViewportPreset): string {
  return `browser-panel-viewport-${preset.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
}

/** The viewport size and image quality menus, page audio on/off and Stop, for any open session. */
function SessionActions() {
  const audioMuted = useBrowserPanelStore((s) => s.audioMuted);
  const setAudioMuted = useBrowserPanelStore((s) => s.setAudioMuted);
  const endBrowserSession = useBrowserPanelStore((s) => s.endBrowserSession);
  const sessionId = useBrowserPanelStore((s) => s.sessionId);
  // An embedded tab shown natively has no image stream: its quality does not apply.
  const native = useNativeEmbeddedTarget() !== null;
  return (
    <div className="flex items-center">
      <BrowserDownloadsMenu sessionId={sessionId} />
      <ViewportMenu native={native} />
      {!native && <StreamQualityMenu />}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="muted"
            size="icon-sm"
            aria-label={audioMuted ? 'Turn audio on' : 'Turn audio off'}
            aria-pressed={!audioMuted}
            onClick={() => void setAudioMuted(!audioMuted)}
            data-testid="browser-panel-audio-toggle"
          >
            {audioMuted ? <VolumeX className="icon-base" /> : <Volume2 className="icon-base" />}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">
          {audioMuted ? 'Turn audio on (it plays on the runner machine)' : 'Turn audio off'}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="muted-destructive"
            size="icon-sm"
            aria-label="Stop browser"
            onClick={() => void endBrowserSession()}
            data-testid="browser-panel-stop"
          >
            <Square className="icon-base" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">Stop browser (closes the page)</TooltipContent>
      </Tooltip>
    </div>
  );
}

/**
 * The size a device menu shows and how a choice applies: a streamed page is
 * resized; an embedded tab shown natively keeps the panel's size for Desktop
 * and sits at a phone or tablet size, centered and scaled down to fit.
 */
function useDeviceSize(native: boolean) {
  const viewport = useBrowserPanelStore((s) => s.viewport);
  const nativeDevice = useBrowserPanelStore((s) => s.nativeDevice);
  const resizeViewport = useBrowserPanelStore((s) => s.resizeViewport);
  const setNativeDevice = useBrowserPanelStore((s) => s.setNativeDevice);
  if (!native) {
    return {
      ...viewport,
      current: presetOfSize(viewport.width, viewport.height),
      fitsPanel: false,
      // A streamed page has no panel size to fill: null (never offered here) changes nothing.
      choose: (preset: BrowserViewportPreset | null) => {
        if (preset) void resizeViewport(preset.width, preset.height);
      },
    };
  }
  const size = nativeDevice ?? viewport;
  return {
    ...size,
    current: nativeDevice ? presetOfSize(nativeDevice.width, nativeDevice.height) : undefined,
    fitsPanel: nativeDevice === null,
    /** A preset, or null to fill the panel again. */
    choose: (preset: BrowserViewportPreset | null) =>
      setNativeDevice(preset ? { width: preset.width, height: preset.height } : null),
  };
}

/** Device size menu: desktop, or a phone / tablet preset like Chrome DevTools' device toolbar. */
function ViewportMenu({ native }: { native: boolean }) {
  const { width, height, current, fitsPanel, choose } = useDeviceSize(native);
  const menu = useTooltipMenu();
  const label = fitsPanel ? 'Fit panel' : current?.name;
  const Icon = BROWSER_SESSION_PHONE_PRESETS.some((p) => p.width === width)
    ? Smartphone
    : BROWSER_SESSION_TABLET_PRESETS.some((p) => p.width === width)
      ? Tablet
      : Monitor;

  const item = (preset: BrowserViewportPreset) => {
    const selected = preset === current;
    return (
      <DropdownMenuItem
        key={preset.name}
        size="xs"
        onClick={() => choose(preset)}
        aria-checked={selected}
        role="menuitemradio"
        data-testid={presetTestId(preset)}
      >
        <Check className={cn(!selected && 'invisible')} />
        <span className="flex-1">{preset.name}</span>
        <span className="text-muted-foreground ml-4 tabular-nums">
          {preset.width}×{preset.height}
        </span>
      </DropdownMenuItem>
    );
  };

  return (
    <DropdownMenu {...menu.menuProps}>
      <Tooltip {...menu.tooltipProps}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="muted"
              size="icon-sm"
              aria-label="Viewport size"
              data-testid="browser-panel-viewport-menu"
            >
              <Icon className="icon-base" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">
          {label ? `${label} (${width}×${height})` : `Viewport ${width}×${height}`}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        size="xs"
        className="max-h-[70vh] overflow-y-auto"
        {...menu.contentProps}
      >
        {native && (
          <>
            <DropdownMenuItem
              size="xs"
              onClick={() => choose(null)}
              aria-checked={fitsPanel}
              role="menuitemradio"
              data-testid="browser-panel-viewport-fit-panel"
            >
              <Check className={cn(!fitsPanel && 'invisible')} />
              <span className="flex-1">Fit panel</span>
              <span className="text-muted-foreground ml-4">Panel size</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuLabel size="xs">Desktop</DropdownMenuLabel>
        {BROWSER_SESSION_DESKTOP_PRESETS.map(item)}
        <DropdownMenuSeparator />
        <DropdownMenuLabel size="xs">Phones</DropdownMenuLabel>
        {BROWSER_SESSION_PHONE_PRESETS.map(item)}
        <DropdownMenuSeparator />
        <DropdownMenuLabel size="xs">Tablets</DropdownMenuLabel>
        {BROWSER_SESSION_TABLET_PRESETS.map(item)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Image quality menu: how sharp the streamed frames are, apart from the page size. */
function StreamQualityMenu() {
  const streamQuality = useBrowserPanelStore((s) => s.streamQuality);
  const menu = useTooltipMenu();
  const current = STREAM_QUALITY_OPTIONS.find((o) => o.quality === streamQuality);
  return (
    <DropdownMenu {...menu.menuProps}>
      <Tooltip {...menu.tooltipProps}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="muted"
              size="icon-sm"
              aria-label="Image quality"
              data-testid="browser-panel-stream-quality-menu"
            >
              <Gauge className="icon-base" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">
          Image quality{current ? `: ${current.name}` : ''}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="start" size="xs" {...menu.contentProps}>
        <DropdownMenuLabel size="xs">Image quality</DropdownMenuLabel>
        <StreamQualityItems />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const STREAM_QUALITY_OPTIONS: { quality: BrowserStreamQuality; name: string; hint: string }[] = [
  { quality: 'auto', name: 'Auto', hint: 'Panel size' },
  { quality: 'high', name: 'High', hint: 'Full viewport' },
  { quality: 'saver', name: 'Data saver', hint: 'Half size' },
];

/**
 * How sharp the frames are, apart from the page size above: Auto sends them at
 * the panel's size on screen, High at the full viewport, Data saver at half the
 * panel size. A recording by the agent always streams at High.
 */
function StreamQualityItems() {
  const streamQuality = useBrowserPanelStore((s) => s.streamQuality);
  const setStreamQuality = useBrowserPanelStore((s) => s.setStreamQuality);
  return STREAM_QUALITY_OPTIONS.map(({ quality, name, hint }) => {
    const selected = quality === streamQuality;
    return (
      <DropdownMenuItem
        key={quality}
        size="xs"
        onClick={() => setStreamQuality(quality)}
        aria-checked={selected}
        role="menuitemradio"
        data-testid={`browser-panel-stream-quality-${quality}`}
      >
        <Check className={cn(!selected && 'invisible')} />
        <span className="flex-1">{name}</span>
        <span className="text-muted-foreground ml-4">{hint}</span>
      </DropdownMenuItem>
    );
  });
}

function BrowserDialogPrompt({
  dialog,
}: {
  dialog: { type: string; message: string; defaultValue?: string };
}) {
  const answerDialog = useBrowserPanelStore((s) => s.answerDialog);
  const [promptText, setPromptText] = useState(dialog.defaultValue ?? '');
  const isPrompt = dialog.type === 'prompt';

  return (
    <div
      role="alertdialog"
      aria-label={`Page ${dialog.type} dialog`}
      className="bg-muted/50 border-border flex flex-col gap-1.5 rounded-md border p-2 text-xs"
      data-testid="browser-panel-dialog"
    >
      <div className="flex items-start gap-1.5">
        <MessageSquareWarning className="icon-sm text-muted-foreground mt-0.5 shrink-0" />
        <span className="min-w-0 break-words">{dialog.message || `(${dialog.type})`}</span>
      </div>
      {isPrompt && (
        <Input
          value={promptText}
          onChange={(e) => setPromptText(e.target.value)}
          className="h-7"
          data-testid="browser-panel-dialog-input"
        />
      )}
      <div className="flex justify-end gap-1.5">
        {dialog.type !== 'alert' && (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => void answerDialog(false)}
            data-testid="browser-panel-dialog-dismiss"
          >
            Cancel
          </Button>
        )}
        <Button
          size="xs"
          onClick={() => void answerDialog(true, isPrompt ? promptText : undefined)}
          data-testid="browser-panel-dialog-accept"
        >
          OK
        </Button>
      </div>
    </div>
  );
}
