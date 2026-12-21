import type {
  DesktopStreamSource,
  DesktopStreamState,
  WSDesktopActionData,
  WSDesktopFrameData,
} from '@funny/shared';
import type { TFunction } from 'i18next';
import {
  AppWindow,
  Camera,
  CircleAlert,
  Check,
  Maximize,
  Minimize,
  Monitor,
  Paperclip,
  Play,
  Square,
  type LucideIcon,
} from 'lucide-react';
import { type MutableRefObject, type RefObject, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { StreamQualityMenu } from '@/components/StreamQualityMenu';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { type DesktopStreamControl, useDesktopStream } from '@/hooks/use-desktop-stream';
import { sendFileToComposer } from '@/lib/composer-attachments';
import {
  captureLiveFrame,
  copyPngToClipboard,
  type LiveFrameElement,
} from '@/lib/desktop-frame-capture';
import { toRawFileSrc } from '@/lib/raw-file-src';
import { desktopStreamVideo } from '@/lib/realtime/desktop-stream-frames';
import { cn } from '@/lib/utils';
import {
  type DesktopPanelNote,
  type DesktopStreamVideoSize,
  useDesktopPanelStore,
  useDesktopStreamNotes,
  useDesktopStreamView,
  useDesktopThreadView,
} from '@/stores/desktop-panel-store';
import { useThreadId } from '@/stores/thread-context';

/**
 * The Desktop panel: what the open thread's agent does on the user's desktop
 * through `funny_desktop`. On top, the latest capture taken after an action, or
 * the live stream of the user's screen when the user starts it (both desktop
 * preferences on); the agent's actions below, newest first.
 */
export function DesktopPane() {
  const { t } = useTranslation();
  const threadId = useThreadId();
  const { actions, frame, notes } = useDesktopThreadView(threadId);
  const streamNotes = useDesktopStreamNotes();
  const live = useDesktopStream();
  const entries = activityEntries(actions, notes, streamNotes);
  // Off with no capture: no screen and no frame tools, only what the view is and how to start it.
  const off = live.allowed && live.paused && !frame?.path;

  if (off && entries.length === 0) return <LiveOffNotice control={live} frame={frame} fill />;
  if (!actions.length && !frame && !live.allowed) {
    return (
      <EmptyState
        icon={Monitor}
        fill
        title={t('desktopPanel.emptyTitle', 'No desktop activity')}
        description={t(
          'desktopPanel.emptyDescription',
          'When this thread’s agent operates your desktop apps, you see each action and the screen here.',
        )}
        testId="desktop-pane-empty"
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="desktop-pane">
      <div className="border-border border-b p-2">
        {off ? (
          <LiveOffNotice control={live} frame={frame} />
        ) : live.allowed ? (
          <LiveScreen control={live} lastFrame={frame} />
        ) : (
          <LastCapture frame={frame} />
        )}
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <ol className="flex flex-col gap-1 p-2" data-testid="desktop-pane-actions">
          {entries.map((entry) =>
            entry.note ? (
              <NoteRow key={entry.note.id} note={entry.note} />
            ) : (
              <ActionRow key={entry.action.seq} action={entry.action} />
            ),
          )}
        </ol>
      </ScrollArea>
    </div>
  );
}

/** The capture taken after the agent's last action, or why there is none. */
function LastCapture({ frame }: { frame: WSDesktopFrameData | undefined }) {
  const { t } = useTranslation();
  if (frame?.path) {
    return (
      <img
        src={toRawFileSrc(frame.path)}
        alt={t('desktopPanel.frameAlt', 'The screen after the agent’s last action')}
        className="border-border w-full rounded-md border object-contain"
        data-testid="desktop-pane-frame"
      />
    );
  }
  return (
    <p className="text-muted-foreground text-xs" data-testid="desktop-pane-no-frame">
      {frame?.unavailable ??
        t('desktopPanel.waitingFrame', 'The screen shows here after the agent’s next action.')}
    </p>
  );
}

/**
 * The live view while it is off and there is no capture to show: a centered
 * status with Start and what it would show, instead of a toolbar whose tools
 * have nothing to act on. It fills the panel when there is no activity either.
 */
function LiveOffNotice({
  control,
  frame,
  fill = false,
}: {
  control: DesktopStreamControl;
  frame: WSDesktopFrameData | undefined;
  fill?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <EmptyState
      icon={Monitor}
      fill={fill}
      title={t('desktopPanel.offTitle', 'Live view is off')}
      description={
        frame?.unavailable ??
        t(
          'desktopPanel.offDescription',
          'Start it to see your screen here. The screen also shows after the agent’s next action.',
        )
      }
      action={<StreamControls control={control} size="sm" />}
      testId="desktop-pane-off"
    />
  );
}

type ActivityEntry =
  | { at: number; action: WSDesktopActionData; note?: undefined }
  | { at: number; note: DesktopPanelNote; action?: undefined };

/**
 * The activity list, newest first: the agent's actions, the captures taken
 * after them, and the live view starting and stopping.
 */
function activityEntries(
  actions: WSDesktopActionData[],
  notes: DesktopPanelNote[] | undefined,
  streamNotes: DesktopPanelNote[],
): ActivityEntry[] {
  const entries: ActivityEntry[] = [
    ...actions.map((action) => ({ at: action.at, action })),
    ...[...(notes ?? []), ...streamNotes].map((note) => ({ at: note.at, note })),
  ];
  // Stable: an action and the capture taken after it keep their order on a tie.
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => b.entry.at - a.entry.at || b.index - a.index)
    .map(({ entry }) => entry);
}

/** What a note says in the list. */
function noteLabel(t: TFunction, note: DesktopPanelNote): string {
  switch (note.kind) {
    case 'live-started':
      return note.detail === 'window'
        ? t('desktopPanel.noteLiveStartedWindow', 'Live view started · one window')
        : t('desktopPanel.noteLiveStartedScreen', 'Live view started · whole screen');
    case 'live-stopped':
      return t('desktopPanel.noteLiveStopped', 'Live view stopped');
    case 'captured':
      return t('desktopPanel.noteCaptured', 'Screen captured');
    case 'capture-unavailable':
      return t('desktopPanel.noteCaptureUnavailable', 'Screen not captured');
  }
}

const NOTE_ICONS: Record<DesktopPanelNote['kind'], LucideIcon> = {
  'live-started': Play,
  'live-stopped': Square,
  captured: Camera,
  'capture-unavailable': CircleAlert,
};

/**
 * The text and time of an activity row. The text keeps at least 8rem: in a
 * narrow panel the time wraps under it instead of squeezing the text into a
 * column of a few letters.
 */
const ROW_BODY = 'flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2';
const ROW_TEXT = 'min-w-0 grow basis-32 break-words';

/** A start, stop or capture in the activity list, quieter than the agent's actions. */
function NoteRow({ note }: { note: DesktopPanelNote }) {
  const { t } = useTranslation();
  const Icon = NOTE_ICONS[note.kind];
  const detail = note.kind === 'live-started' ? undefined : note.detail;
  return (
    <li
      className="text-muted-foreground flex items-start gap-2 rounded-md px-2 py-1 text-xs"
      data-testid={`desktop-note-${note.id}`}
    >
      <Icon className="mt-0.5 size-3.5 shrink-0" />
      <div className={ROW_BODY}>
        <span className={ROW_TEXT}>
          {noteLabel(t, note)}
          {detail ? <span> · {detail}</span> : null}
        </span>
        <time className="text-2xs shrink-0">{new Date(note.at).toLocaleTimeString()}</time>
      </div>
    </li>
  );
}

/** One thing the agent did on the desktop. */
function ActionRow({ action }: { action: WSDesktopActionData }) {
  return (
    <li
      className={cn(
        'flex items-start gap-2 rounded-md px-2 py-1 text-xs',
        !action.ok && 'text-destructive',
      )}
      data-testid={`desktop-action-${action.seq}`}
    >
      {action.ok ? (
        <Check className="text-muted-foreground mt-0.5 size-3.5 shrink-0" />
      ) : (
        <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
      )}
      <div className={ROW_BODY}>
        <span className={ROW_TEXT}>
          {action.label}
          {action.app ? <span className="text-muted-foreground"> · {action.app}</span> : null}
          {action.error ? <span className="text-muted-foreground"> · {action.error}</span> : null}
        </span>
        <time className="text-2xs text-muted-foreground shrink-0">
          {new Date(action.at).toLocaleTimeString()}
        </time>
      </div>
    </li>
  );
}

/** Why the running live view shows no screen: waiting for consent (or a window), stopped, or starting. */
function liveStatusMessage(
  t: TFunction,
  state: DesktopStreamState,
  reason: string | undefined,
  source: DesktopStreamSource,
): string {
  if (state === 'consent' && source === 'window') {
    return t(
      'desktopPanel.streamPickWindow',
      'Pick the window to show: in the dialog on your desktop, or by clicking it.',
    );
  }
  if (state === 'consent') {
    return t(
      'desktopPanel.streamConsent',
      'Allow screen sharing in the dialog on your desktop to see it here.',
    );
  }
  if (state === 'unavailable' || state === 'stopped') {
    return reason ?? t('desktopPanel.streamStopped', 'The live view stopped.');
  }
  return t('desktopPanel.streamStarting', 'Starting the live view of your screen…');
}

/**
 * The screen: its tools, then the capture after the agent's last action while
 * the live view is off (as it opens), or the live stream and why it shows nothing yet.
 */
function LiveScreen({
  control,
  lastFrame,
}: {
  control: DesktopStreamControl;
  lastFrame: WSDesktopFrameData | undefined;
}) {
  const { paused } = control;
  const { state, frame, video } = useDesktopStreamView();
  // What the tools act on: the element showing the screen, and the box that goes full screen.
  const frameRef = useRef<LiveFrameElement | null>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const live = !paused && state === 'live';
  const showing = live && (!!video || !!frame);

  return (
    <div className="flex flex-col gap-2" data-testid="desktop-pane-live">
      <LiveToolbar control={control} showing={showing} frameRef={frameRef} screenRef={screenRef} />
      {/* Full screen shows this box alone: the screen, centered, as large as it fits. */}
      <div
        ref={screenRef}
        className="bg-background [&:fullscreen]:flex [&:fullscreen]:items-center [&:fullscreen]:justify-center [&:fullscreen>*]:max-h-full [&:fullscreen>*]:w-auto [&:fullscreen>*]:max-w-full"
      >
        {paused ? (
          <StoppedScreen frame={lastFrame} onStart={() => control.setPaused(false)} />
        ) : (
          <StreamedScreen live={live} frameRef={frameRef} />
        )}
      </div>
    </div>
  );
}

/**
 * The live view while it is off: the capture after the agent's last action
 * under a scrim that says the view is stopped (like the browser panel's
 * disconnected screen), so a still picture is not taken for the live screen.
 */
function StoppedScreen({
  frame,
  onStart,
}: {
  frame: WSDesktopFrameData | undefined;
  onStart: () => void;
}) {
  const { t } = useTranslation();
  if (!frame?.path) return <LastCapture frame={frame} />;
  return (
    <div className="relative" data-testid="desktop-pane-stopped">
      <LastCapture frame={frame} />
      <div className="bg-background/80 text-muted-foreground absolute inset-0 flex flex-col items-center justify-center gap-3 rounded-md px-6 text-center text-sm">
        <div className="flex flex-col gap-1">
          <span className="text-foreground font-medium">
            {t('desktopPanel.stoppedTitle', 'Live view stopped')}
          </span>
          <span className="text-xs">
            {t('desktopPanel.stoppedDescription', {
              defaultValue: 'Screen captured after the agent’s last action, at {{time}}.',
              time: new Date(frame.at).toLocaleTimeString(),
            })}
          </span>
        </div>
        <Button
          variant="outline"
          size="xs"
          onClick={onStart}
          data-testid="desktop-pane-stopped-start"
        >
          <Play />
          {t('desktopPanel.streamStart', 'Start')}
        </Button>
      </div>
    </div>
  );
}

/** The running live view: the video, the JPEG frame, or why it shows no screen yet. */
function StreamedScreen({
  live,
  frameRef,
}: {
  live: boolean;
  frameRef: MutableRefObject<LiveFrameElement | null>;
}) {
  const { t } = useTranslation();
  const { state, reason, frame, video } = useDesktopStreamView();
  const source = useDesktopPanelStore((panel) => panel.streamSource);
  if (live && video) return <LiveVideo size={video} frameRef={frameRef} />;
  if (live && frame) {
    return (
      <img
        ref={(element) => {
          frameRef.current = element;
        }}
        src={frame.src}
        width={frame.width || undefined}
        height={frame.height || undefined}
        alt={t('desktopPanel.streamAlt', 'Live view of your screen')}
        className="border-border h-auto w-full rounded-md border object-contain"
        data-testid="desktop-pane-live-frame"
      />
    );
  }
  return (
    <p className="text-muted-foreground text-xs" data-testid="desktop-pane-live-status">
      {liveStatusMessage(t, state, reason, source)}
    </p>
  );
}

/** One small icon of the live view's toolbar, like the browser panel's. */
function ToolButton({
  icon: Icon,
  label,
  testId,
  onClick,
  disabled,
  destructive,
}: {
  icon: LucideIcon;
  label: string;
  testId: string;
  onClick: () => void;
  disabled?: boolean;
  destructive?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={destructive ? 'muted-destructive' : 'muted'}
          size="icon-xs"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          data-testid={testId}
        >
          <Icon className="icon-xs" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

/** Whether `ref`'s element is the one shown full screen. */
function useIsFullscreen(ref: RefObject<HTMLElement | null>): boolean {
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const sync = () => setFullscreen(!!ref.current && document.fullscreenElement === ref.current);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, [ref]);
  return fullscreen;
}

/** The quality menu's button beside the live controls of each size. */
const QUALITY_BUTTON = {
  xs: { size: 'icon-xs', iconClassName: 'icon-xs' },
  sm: { size: 'icon-sm', iconClassName: 'icon-base' },
} as const;

/**
 * Start / stop the live view, what it shows (the whole screen or one window),
 * its picture quality, and, while one window streams, picking another one.
 */
function StreamControls({
  control,
  size = 'xs',
}: {
  control: DesktopStreamControl;
  /** `xs` in the toolbar, `sm` as the centered status's action; button and select share it. */
  size?: 'xs' | 'sm';
}) {
  const { t } = useTranslation();
  const { paused, setPaused, source, app, setSource, pickWindow } = control;
  return (
    <div className={cn('flex items-center', size === 'sm' ? 'gap-2' : 'gap-1')}>
      <Button
        variant={paused ? 'default' : 'muted-destructive'}
        size={size}
        onClick={() => setPaused(!paused)}
        title={
          paused
            ? t('desktopPanel.streamResume', 'Show my screen live')
            : t('desktopPanel.streamPause', 'Stop the live view (your screen stops being sent)')
        }
        data-testid="desktop-pane-live-toggle"
      >
        {paused ? <Play /> : <Square />}
        {paused ? t('desktopPanel.streamStart', 'Start') : t('desktopPanel.streamStop', 'Stop')}
      </Button>
      <Select
        value={source}
        onValueChange={(value) => setSource(value === 'window' ? 'window' : 'screen')}
      >
        <SelectTrigger
          size={size}
          className="w-auto"
          aria-label={t('desktopPanel.streamSource', 'What the live view shows')}
          data-testid="desktop-pane-live-source"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="screen" data-testid="desktop-pane-live-source-screen">
            {t('desktopPanel.sourceScreen', 'Whole screen')}
          </SelectItem>
          <SelectItem value="window" data-testid="desktop-pane-live-source-window">
            {app
              ? t('desktopPanel.sourceAgentWindow', '{{app}} window', { app })
              : t('desktopPanel.sourceWindow', 'One window')}
          </SelectItem>
        </SelectContent>
      </Select>
      <StreamQualityMenu
        source="desktop"
        testIdPrefix="desktop-pane"
        variant="muted"
        {...QUALITY_BUTTON[size]}
      />
      {!paused && source === 'window' ? (
        <ToolButton
          icon={AppWindow}
          label={t('desktopPanel.pickWindow', 'Choose another window')}
          testId="desktop-pane-live-pick-window"
          onClick={pickWindow}
        />
      ) : null}
    </div>
  );
}

/**
 * The live view's tools: start / stop and what it shows, then copy the
 * current frame, attach it to the open thread's next message, and full
 * screen. The frame tools need a frame on screen.
 */
function LiveToolbar({
  control,
  showing,
  frameRef,
  screenRef,
}: {
  control: DesktopStreamControl;
  showing: boolean;
  frameRef: RefObject<LiveFrameElement | null>;
  screenRef: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation();
  const threadId = useThreadId();
  const fullscreen = useIsFullscreen(screenRef);
  const noFrame = t('desktopPanel.noFrame', 'There is no frame to capture yet.');

  const copyFrame = async () => {
    try {
      const png = await captureLiveFrame(frameRef.current);
      if (!png) return void toast.error(noFrame);
      if (await copyPngToClipboard(png)) {
        toast.success(t('desktopPanel.frameCopied', 'Screen copied to the clipboard'));
      } else {
        toast.error(t('desktopPanel.clipboardUnavailable', 'This browser cannot copy images.'));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  const attachFrame = async () => {
    const png = await captureLiveFrame(frameRef.current).catch(() => null);
    if (!png) return void toast.error(noFrame);
    const file = new File([png], `desktop-${Date.now()}.png`, { type: 'image/png' });
    if (threadId && sendFileToComposer(threadId, file)) {
      toast.success(t('desktopPanel.frameAttached', 'Screen attached to your next message'));
    } else {
      toast.error(t('desktopPanel.noComposer', 'Open a thread to attach the screen to it.'));
    }
  };

  const toggleFullscreen = () => {
    const request = fullscreen ? document.exitFullscreen() : screenRef.current?.requestFullscreen();
    request?.catch((error: Error) => toast.error(error.message));
  };

  return (
    <div className="flex flex-wrap items-center gap-1" data-testid="desktop-pane-toolbar">
      <StreamControls control={control} />
      <div className="flex-1" />
      <ToolButton
        icon={Camera}
        label={t('desktopPanel.toolCopy', 'Copy the screen to the clipboard')}
        testId="desktop-pane-copy-frame"
        disabled={!showing}
        onClick={() => void copyFrame()}
      />
      <ToolButton
        icon={Paperclip}
        label={t('desktopPanel.toolAttach', 'Attach the screen to your next message')}
        testId="desktop-pane-attach-frame"
        disabled={!showing || !threadId}
        onClick={() => void attachFrame()}
      />
      <ToolButton
        icon={fullscreen ? Minimize : Maximize}
        label={
          fullscreen
            ? t('desktopPanel.toolExitFullscreen', 'Exit full screen')
            : t('desktopPanel.toolFullscreen', 'Full screen')
        }
        testId="desktop-pane-fullscreen"
        disabled={!showing}
        onClick={toggleFullscreen}
      />
    </div>
  );
}

/**
 * The video stream: the decoder draws each frame on this canvas. Its pixel size
 * is the video's, which also gives the box its aspect ratio.
 */
function LiveVideo({
  size,
  frameRef,
}: {
  size: DesktopStreamVideoSize;
  frameRef: MutableRefObject<LiveFrameElement | null>;
}) {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    frameRef.current = canvas;
    const detach = desktopStreamVideo.attach(canvas);
    return () => {
      detach();
      if (frameRef.current === canvas) frameRef.current = null;
    };
  }, [frameRef]);

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={t('desktopPanel.streamAlt', 'Live view of your screen')}
      className="border-border h-auto w-full rounded-md border"
      width={size.width}
      height={size.height}
      data-testid="desktop-pane-live-video"
    />
  );
}
