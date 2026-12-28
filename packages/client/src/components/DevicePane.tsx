import type { EmulatorStartOptions } from '@funny/shared/emulator-controls';
import { type KnownPhone, phoneTransport } from '@funny/shared/phone-connect';
import {
  ArrowLeft,
  Circle,
  Hand,
  Pause,
  Play,
  Power,
  RefreshCw,
  ScrollText,
  Smartphone,
  Square,
  Trash2,
  TabletSmartphone,
  Volume1,
  Volume2,
} from 'lucide-react';
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { AvdLauncherList } from '@/components/device-panel/AvdLauncherList';
import { useEmulatorStartOptions } from '@/components/device-panel/AvdStartMenu';
import { ConnectPhoneDialog } from '@/components/device-panel/connect-phone/ConnectPhoneDialog';
import { DeviceReservationsSection } from '@/components/device-panel/DeviceReservationsSection';
import { EmulatorControls } from '@/components/device-panel/EmulatorControls';
import { KnownPhones } from '@/components/device-panel/KnownPhones';
import { PhoneHelperMenu, PhoneHelperNotice } from '@/components/device-panel/PhoneHelper';
import { PhoneProblems } from '@/components/device-panel/PhoneProblems';
import { PhoneZoom } from '@/components/device-panel/PhoneZoom';
import { useDockPanelVisible } from '@/components/dockview/panel-visibility';
import { StreamQualityMenu } from '@/components/StreamQualityMenu';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger, WithTooltip } from '@/components/ui/tooltip';
import { useDeviceStream } from '@/hooks/use-device-stream';
import { useDeviceTouch } from '@/hooks/use-device-touch';
import { type ConnectedDeviceDTO, deviceApi, type DeviceStatusDTO } from '@/lib/api/device';
import { deviceStreamVideo } from '@/lib/realtime/device-stream';
import { setVisibleInterval } from '@/lib/visible-interval';
import { useDeviceReservationsStore } from '@/stores/device-reservations-store';
import { useDeviceUsageStore } from '@/stores/device-usage-store';
import { useStreamQuality } from '@/stores/stream-quality-store';

/** How long to wait before looking again while the tab is hidden or a frame failed. */
const FRAME_RETRY_MS = 750;
/** How often the panel looks for devices while there is one, or one is booting. */
const STATUS_POLL_MS = 3_000;
/** How often it looks while there is none: only so a phone plugged in shows up. */
const IDLE_STATUS_POLL_MS = 15_000;
/** How long a started emulator may take to be listed by adb. */
const BOOT_WAIT_MS = 90_000;

function deviceLabel(device: ConnectedDeviceDTO): string {
  const name = device.model || device.device || device.serial;
  if (device.isEmulator) return `${name} (${device.serial})`;
  return `${name} · ${phoneTransport(device.serial) === 'wifi' ? 'Wi-Fi' : 'USB'}`;
}

/**
 * Check now, then keep checking: an emulator that boots, a phone plugged in or
 * a runner restarted after a failure appears without a manual refresh. A
 * reservation that changed is a reason to check at once.
 */
function useStatusPolling(
  shown: boolean,
  pollMs: number,
  onAnswer: (res: Awaited<ReturnType<typeof deviceApi.status>>) => void,
) {
  const reservationChanges = useDeviceReservationsStore((s) => s.changes);
  useEffect(() => {
    if (!shown) return;
    const controller = new AbortController();
    // One check at a time: a slow answer is not overtaken by the next tick.
    let inFlight = false;
    const poll = async () => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      const res = await deviceApi.status(controller.signal);
      inFlight = false;
      if (!controller.signal.aborted) onAnswer(res);
    };
    void poll();
    const stopPolling = setVisibleInterval(() => void poll(), pollMs);
    return () => {
      controller.abort();
      stopPolling();
    };
  }, [onAnswer, shown, pollMs, reservationChanges]);
}

/** An emulator was started and adb does not list it yet. */
function useBooting(listed: boolean) {
  const [booting, setBooting] = useState(false);
  const expectDevice = useCallback(() => setBooting(true), []);
  if (booting && listed) setBooting(false);
  useEffect(() => {
    if (!booting) return;
    const id = window.setTimeout(() => setBooting(false), BOOT_WAIT_MS);
    return () => window.clearTimeout(id);
  }, [booting]);
  return { booting, expectDevice };
}

/** Whether a thread has a device: an agent's emulator is reserved before adb lists it. */
function holdsDevice(status: DeviceStatusDTO | null): boolean {
  return (status?.reservations?.leases.length ?? 0) > 0;
}

/** Looks for devices while `shown`: a workbench tab behind another stays mounted. */
function useDeviceStatus(shown: boolean) {
  const [status, setStatus] = useState<DeviceStatusDTO | null>(null);
  const [loading, setLoading] = useState(true);
  /** Why the last status check failed; a failed check is not a missing SDK. */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedSerial, setSelectedSerial] = useState<string | null>(null);

  const applyStatus = useCallback((value: DeviceStatusDTO) => {
    setLoadError(null);
    // The sidebar's phone marks would lead here, to a panel with no device.
    if (value.devices.length === 0) useDeviceUsageStore.getState().clearAll();
    // A poll that finds nothing new keeps the same object, so nothing re-renders.
    setStatus((prev) => (prev && JSON.stringify(prev) === JSON.stringify(value) ? prev : value));
    const online = value.devices.filter((d) => d.state === 'device');
    setSelectedSerial((prev) => {
      if (prev && online.some((d) => d.serial === prev)) return prev;
      return online[0]?.serial ?? null;
    });
  }, []);

  const refresh = useCallback(async () => {
    const res = await deviceApi.status();
    if (res.isOk()) applyStatus(res.value);
    else {
      // A device already on screen stays; the failure still needs to be seen.
      setLoadError(res.error.message);
      toast.error(`Failed to check Android devices: ${res.error.message}`);
    }
    setLoading(false);
  }, [applyStatus]);

  const listed = status !== null && status.devices.length > 0;
  const { booting, expectDevice } = useBooting(listed);
  const pollMs = listed || booting || holdsDevice(status) ? STATUS_POLL_MS : IDLE_STATUS_POLL_MS;

  const applyAnswer = useCallback(
    (res: Awaited<ReturnType<typeof deviceApi.status>>) => {
      if (res.isOk()) applyStatus(res.value);
      else if (res.error.message !== 'Request aborted') setLoadError(res.error.message);
      setLoading(false);
    },
    [applyStatus],
  );
  useStatusPolling(shown, pollMs, applyAnswer);

  return { status, loading, loadError, selectedSerial, setSelectedSerial, refresh, expectDevice };
}

interface ShownFrame {
  src: string;
  width: number;
  height: number;
}

/** Resolves after `ms`, or at once when the signal aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const id = window.setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        window.clearTimeout(id);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * The device's screen, one frame after another: the next is asked for as soon
 * as the previous one arrived, so the rate is what the device and the network
 * allow. Paused, it shows one frame; a new `nonce` (after an input) asks for a
 * fresh one at once. Not `enabled` (the live video shows the screen), it asks
 * for nothing.
 */
function useDeviceFrames(
  serial: string,
  live: boolean,
  nonce: number,
  enabled: boolean,
): ShownFrame | null {
  const [frame, setFrame] = useState<ShownFrame | null>(null);
  const quality = useStreamQuality('device');

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const run = async () => {
      do {
        if (document.hidden) {
          await pause(FRAME_RETRY_MS, signal);
          continue;
        }
        const res = await deviceApi.screenFrame(serial, quality, signal);
        if (signal.aborted) return;
        if (res.isOk()) {
          const { blob, deviceWidth, deviceHeight } = res.value;
          setFrame({ src: URL.createObjectURL(blob), width: deviceWidth, height: deviceHeight });
        } else {
          await pause(FRAME_RETRY_MS, signal);
        }
      } while (live && !signal.aborted);
    };
    void run();
    return () => controller.abort();
  }, [serial, live, nonce, enabled, quality]);

  // A frame's object URL is freed once a newer frame replaced it, or on unmount.
  useEffect(
    () => () => {
      if (frame) URL.revokeObjectURL(frame.src);
    },
    [frame],
  );

  return frame;
}

const SCREEN_SURFACE_CLASS =
  'border-border max-h-full max-w-full cursor-pointer touch-none rounded-md border object-contain select-none';

/** What the surface takes from `useDeviceTouch`: its pointer handlers and its mark. */
type SurfaceProps = ReturnType<typeof useDeviceTouch>['surfaceProps'];

/** The device's live video: the decoder draws each frame on this canvas. */
function DeviceVideo({
  serial,
  size,
  surfaceProps,
}: {
  serial: string;
  size: { width: number; height: number };
  surfaceProps: SurfaceProps;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    return deviceStreamVideo.attach(canvas);
  }, []);

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={`Android device ${serial}`}
      width={size.width}
      height={size.height}
      {...surfaceProps}
      className={SCREEN_SURFACE_CLASS}
      data-testid="device-screen-video"
    />
  );
}

function DeviceScreen({
  serial,
  live,
  frameNonce,
  onBumpFrame,
}: {
  serial: string;
  live: boolean;
  frameNonce: number;
  onBumpFrame: () => void;
}) {
  const { t } = useTranslation();
  const stageRef = useRef<HTMLDivElement>(null);
  // The device's own video when the browser decodes it; captures until its
  // first frame, while paused, and when the device cannot send video.
  const stream = useDeviceStream(serial, live);
  const frame = useDeviceFrames(serial, live, frameNonce, !stream.video);
  const deviceSize = stream.video
    ? (stream.device ?? stream.video)
    : { width: frame?.width ?? 0, height: frame?.height ?? 0 };

  const sendInput = useCallback(
    async (body: Parameters<typeof deviceApi.input>[0]) => {
      const res = await deviceApi.input(body);
      if (res.isErr()) {
        toast.error(res.error.message);
        return;
      }
      window.setTimeout(onBumpFrame, 120);
    },
    [onBumpFrame],
  );

  // Captures (no video) are not live while paused: show the screen after a gesture.
  const touch = useDeviceTouch({
    serial,
    deviceSize,
    stageRef,
    onGestureEnd: () => window.setTimeout(onBumpFrame, 120),
  });

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      void sendInput({ serial, action: 'key', key: 'enter' });
    } else if (event.key === 'Backspace') {
      event.preventDefault();
      void sendInput({ serial, action: 'key', key: 'delete' });
    } else if (event.key === 'Escape') {
      event.preventDefault();
      void sendInput({ serial, action: 'key', key: 'back' });
    } else if (event.key.length === 1) {
      event.preventDefault();
      void sendInput({ serial, action: 'type', text: event.key });
    }
  };

  const hardwareButtons: Array<{ key: string; label: string; icon: typeof ArrowLeft }> = [
    { key: 'back', label: t('devicePanel.back', 'Back'), icon: ArrowLeft },
    { key: 'home', label: t('devicePanel.home', 'Home'), icon: Circle },
    { key: 'recents', label: t('devicePanel.recents', 'Recents'), icon: Square },
    { key: 'volume_down', label: t('devicePanel.volDown', 'Volume down'), icon: Volume1 },
    { key: 'volume_up', label: t('devicePanel.volUp', 'Volume up'), icon: Volume2 },
    { key: 'power', label: t('devicePanel.power', 'Power'), icon: Power },
  ];

  return (
    <div
      className="flex min-h-0 flex-1 flex-col outline-hidden"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      data-testid="device-screen-container"
    >
      <div
        ref={stageRef}
        className="bg-muted/30 relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-2"
        data-testid="device-screen-stage"
      >
        {stream.video ? (
          <DeviceVideo serial={serial} size={stream.video} surfaceProps={touch.surfaceProps} />
        ) : !frame ? (
          // No picture yet (or the device stopped answering): never an <img>
          // without a source, which the browser draws as a broken image.
          <LoadingState
            label={t('devicePanel.waitingForScreen', 'Waiting for the screen…')}
            testId="device-screen-waiting"
          />
        ) : (
          <img
            src={frame.src}
            alt={`Android device ${serial}`}
            draggable={false}
            {...touch.surfaceProps}
            className={SCREEN_SURFACE_CLASS}
            data-testid="device-screen-img"
          />
        )}
        {touch.fingerMarks?.map((mark) => (
          <span
            key={mark.finger}
            className="border-primary bg-primary/30 pointer-events-none absolute top-[var(--finger-top)] left-[var(--finger-left)] size-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2"
            style={{ '--finger-left': `${mark.left}px`, '--finger-top': `${mark.top}px` }}
            data-testid="device-finger-mark"
          />
        ))}
      </div>
      <div
        className="border-border flex shrink-0 items-center justify-center gap-1 border-t px-2 py-1.5"
        data-testid="device-hardware-bar"
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t('devicePanel.gestures', 'Gestures')}
              data-testid="device-gesture-help"
            >
              <Hand className="icon-xs" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-64">
            {t(
              'devicePanel.gestureHelp',
              'Drag to swipe or scroll; hold to long-press. Ctrl+drag (⌘+drag) or a trackpad pinch zooms, on an emulator. The wheel scrolls.',
            )}
          </TooltipContent>
        </Tooltip>
        {hardwareButtons.map(({ key, label, icon: Icon }) => (
          <Tooltip key={key}>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => void sendInput({ serial, action: 'key', key })}
                aria-label={label}
                data-testid={`device-key-${key}`}
              >
                <Icon className="icon-xs" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">{label}</TooltipContent>
          </Tooltip>
        ))}
      </div>
    </div>
  );
}

function DeviceLogcatPanel({ serial }: { serial: string }) {
  const { t } = useTranslation();
  const [logs, setLogs] = useState('');
  const [level, setLevel] = useState('W');
  const [loading, setLoading] = useState(false);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    const res = await deviceApi.logs(serial, {
      lines: 150,
      level: level === 'ALL' ? undefined : level,
    });
    if (res.isOk()) setLogs(res.value.logs);
    else toast.error(res.error.message);
    setLoading(false);
  }, [serial, level]);

  useEffect(() => {
    const controller = new AbortController();
    void deviceApi
      .logs(serial, { lines: 150, level: level === 'ALL' ? undefined : level }, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res.isOk()) setLogs(res.value.logs);
        else if (res.error.message !== 'Request aborted') toast.error(res.error.message);
      });
    return () => controller.abort();
  }, [serial, level]);

  const handleClear = async () => {
    const res = await deviceApi.logs(serial, { clear: true });
    if (res.isOk()) setLogs('');
    else toast.error(res.error.message);
  };

  return (
    <div
      className="border-border flex h-48 shrink-0 flex-col border-t"
      data-testid="device-logcat-panel"
    >
      <div className="border-border flex shrink-0 items-center gap-1.5 border-b px-2 py-1">
        <span className="text-muted-foreground text-xs font-medium">Logcat</span>
        <Select value={level} onValueChange={setLevel}>
          <SelectTrigger size="xs" className="w-20" data-testid="device-logcat-level">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All</SelectItem>
            <SelectItem value="I">Info+</SelectItem>
            <SelectItem value="W">Warn+</SelectItem>
            <SelectItem value="E">Error+</SelectItem>
          </SelectContent>
        </Select>
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => void loadLogs()}
            disabled={loading}
            aria-label={t('common.refresh', 'Refresh')}
          >
            <Spinner icon={RefreshCw} size="xs" spinning={loading} />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => void handleClear()}
            aria-label={t('devicePanel.clearLogs', 'Clear logcat')}
          >
            <Trash2 className="icon-xs" />
          </Button>
        </div>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <pre className="text-muted-foreground text-compact p-2 font-mono leading-snug whitespace-pre-wrap">
          {logs || t('devicePanel.noLogs', '(no logs)')}
        </pre>
      </ScrollArea>
    </div>
  );
}

function ConnectPhoneButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  const label = t('devicePanel.phone.connect');
  return (
    <WithTooltip label={label}>
      <Button
        variant="ghost"
        size="icon-xs"
        onClick={onClick}
        aria-label={label}
        data-testid="device-connect-phone"
      >
        <TabletSmartphone className="icon-xs" />
      </Button>
    </WithTooltip>
  );
}

function DeviceToolbar({
  onlineDevices,
  selectedSerial,
  activeDevice,
  activePhone,
  live,
  showLogs,
  onSelectSerial,
  onRefresh,
  onConnectPhone,
  onToggleLive,
  onToggleLogs,
  onStop,
}: {
  onlineDevices: readonly ConnectedDeviceDTO[];
  selectedSerial: string | null;
  activeDevice: ConnectedDeviceDTO | null;
  /** The known phone behind the active device; none for an emulator. */
  activePhone: KnownPhone | undefined;
  live: boolean;
  showLogs: boolean;
  onSelectSerial: (serial: string) => void;
  onRefresh: () => void;
  /** Absent when this runner cannot connect a phone. */
  onConnectPhone?: () => void;
  onToggleLive: () => void;
  onToggleLogs: () => void;
  onStop: () => void;
}) {
  const { t } = useTranslation();
  const refreshLabel = t('devicePanel.refreshDevices', 'Look for devices again');
  const liveLabel = live
    ? t('devicePanel.pauseStream', 'Pause the live screen')
    : t('devicePanel.resumeStream', 'Resume the live screen');
  const logsLabel = showLogs
    ? t('devicePanel.hideLogs', 'Hide logcat')
    : t('devicePanel.showLogs', 'Show logcat');
  const stopLabel = t('devicePanel.stopEmulator', 'Stop emulator');
  return (
    <div className="border-border flex shrink-0 items-center gap-1.5 border-b px-2 py-1.5">
      {onlineDevices.length > 0 ? (
        <Select value={selectedSerial ?? ''} onValueChange={onSelectSerial}>
          <SelectTrigger size="xs" className="min-w-0 flex-1" data-testid="device-select">
            <SelectValue placeholder={t('devicePanel.selectDevice', 'Select device')} />
          </SelectTrigger>
          <SelectContent>
            {onlineDevices.map((d) => (
              <SelectItem key={d.serial} value={d.serial}>
                {deviceLabel(d)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <span className="text-muted-foreground flex-1 truncate text-xs">
          {t('devicePanel.title', 'Android Device')}
        </span>
      )}
      {onConnectPhone && <ConnectPhoneButton onClick={onConnectPhone} />}
      <WithTooltip label={refreshLabel}>
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={onRefresh}
          aria-label={refreshLabel}
          data-testid="device-refresh-btn"
        >
          <RefreshCw className="icon-xs" />
        </Button>
      </WithTooltip>
      {activeDevice && (
        <>
          <StreamQualityMenu source="device" testIdPrefix="device" />
          <WithTooltip label={liveLabel}>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={onToggleLive}
              aria-label={liveLabel}
              data-testid="device-live-toggle"
            >
              {live ? <Pause className="icon-xs" /> : <Play className="icon-xs" />}
            </Button>
          </WithTooltip>
          <WithTooltip label={logsLabel}>
            <Button
              variant={showLogs ? 'secondary' : 'ghost'}
              size="icon-xs"
              onClick={onToggleLogs}
              aria-label={logsLabel}
              data-testid="device-logcat-toggle"
            >
              <ScrollText className="icon-xs" />
            </Button>
          </WithTooltip>
          {!activeDevice.isEmulator && (
            <>
              <PhoneZoom
                serial={activeDevice.serial}
                helperStays={activePhone?.helper === 'kept'}
              />
              <PhoneHelperMenu phone={activePhone} onAnswered={onRefresh} />
            </>
          )}
          {activeDevice.isEmulator && (
            <>
              <EmulatorControls serial={activeDevice.serial} />
              <WithTooltip label={stopLabel}>
                <Button
                  variant="ghost-destructive"
                  size="icon-xs"
                  onClick={onStop}
                  aria-label={stopLabel}
                  data-testid="device-stop-btn"
                >
                  <Square className="icon-xs" />
                </Button>
              </WithTooltip>
            </>
          )}
        </>
      )}
    </div>
  );
}

/** Starts an AVD with the device's start options; it shows as starting for a few seconds. */
function useStartAvd(refresh: () => Promise<void>, expectDevice: () => void) {
  const [startingAvd, setStartingAvd] = useState<string | null>(null);
  const startOptions = useEmulatorStartOptions();
  const handleStartAvd = async (avd: string, oneOff?: EmulatorStartOptions) => {
    setStartingAvd(avd);
    const res = await deviceApi.start(avd, { ...startOptions, ...oneOff });
    if (res.isErr()) {
      toast.error(res.error.message);
      setStartingAvd(null);
      return;
    }
    expectDevice();
    toast.success(`Starting emulator ${avd}…`);
    window.setTimeout(() => {
      void refresh();
      setStartingAvd(null);
    }, 4_000);
  };
  return { startingAvd, handleStartAvd };
}

/**
 * The emulator told to stop: it stays in `adb devices` for a few seconds while
 * it shuts down, and the panel stops showing it at once instead of its dying
 * screen. Once adb no longer lists it, it is forgotten (a restarted AVD may
 * reuse the serial).
 */
function useStopDevice(
  status: DeviceStatusDTO | null,
  selectedSerial: string | null,
  refresh: () => Promise<void>,
) {
  const [stoppingSerial, setStoppingSerial] = useState<string | null>(null);
  if (
    stoppingSerial &&
    status &&
    !onlineDevicesOf(status, null).some((d) => d.serial === stoppingSerial)
  ) {
    setStoppingSerial(null);
  }
  const handleStop = async () => {
    if (!selectedSerial) return;
    const serial = selectedSerial;
    setStoppingSerial(serial);
    const res = await deviceApi.stop(serial);
    if (res.isErr()) {
      setStoppingSerial(null);
      toast.error(res.error.message);
      return;
    }
    toast.success(`Stopped ${serial}`);
    void refresh();
  };
  return { stoppingSerial, handleStop };
}

/** The devices adb reports online, without the one being stopped. */
function onlineDevicesOf(status: DeviceStatusDTO, stoppingSerial: string | null) {
  return status.devices.filter((d) => d.state === 'device' && d.serial !== stoppingSerial);
}

/** The picked device: its screen, and its log when shown. */
function ActiveDevice({
  serial,
  live,
  showLogs,
}: {
  serial: string;
  live: boolean;
  showLogs: boolean;
}) {
  const [frameNonce, setFrameNonce] = useState(0);
  const bumpFrame = useCallback(() => setFrameNonce((n) => n + 1), []);
  return (
    <>
      <DeviceScreen serial={serial} live={live} frameNonce={frameNonce} onBumpFrame={bumpFrame} />
      {showLogs && <DeviceLogcatPanel serial={serial} />}
    </>
  );
}

/**
 * The Device workbench panel: live interactive Android emulator / physical
 * device screen (tap, swipe, keyboard, hardware buttons), AVD start/stop, and
 * collapsible `adb logcat` viewer.
 */
export function DevicePane() {
  const { t } = useTranslation();
  const { status, loading, loadError, selectedSerial, setSelectedSerial, refresh, expectDevice } =
    useDeviceStatus(useDockPanelVisible(true));
  const [live, setLive] = useState(true);
  const [showLogs, setShowLogs] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const showPhone = useCallback(
    (serial: string) => {
      setSelectedSerial(serial);
      void refresh();
    },
    [setSelectedSerial, refresh],
  );

  const { startingAvd, handleStartAvd } = useStartAvd(refresh, expectDevice);

  const { stoppingSerial, handleStop } = useStopDevice(status, selectedSerial, refresh);

  if (loading) {
    return <LoadingState label={t('devicePanel.loading', 'Checking Android devices…')} />;
  }

  if (loadError && !status) {
    return (
      <EmptyState
        icon={Smartphone}
        fill
        title={t('devicePanel.checkFailedTitle', 'Could not check Android devices')}
        description={loadError}
        action={
          <Button
            size="sm"
            variant="outline"
            onClick={() => void refresh()}
            data-testid="device-pane-retry"
          >
            {t('devicePanel.retry', 'Retry')}
          </Button>
        }
        testId="device-pane-check-failed"
      />
    );
  }

  if (!status?.available) {
    return (
      <EmptyState
        icon={Smartphone}
        fill
        title={t('devicePanel.adbMissingTitle', 'Android SDK tools not found')}
        description={t(
          'devicePanel.adbMissingDesc',
          'Install Android SDK Platform-Tools (adb) and set ANDROID_HOME on the runner.',
        )}
        testId="device-pane-unavailable"
      />
    );
  }

  const onlineDevices = onlineDevicesOf(status, stoppingSerial);
  const activeDevice = onlineDevices.find((d) => d.serial === selectedSerial) ?? null;
  const activePhone = status.phones?.find(({ id }) => id === activeDevice?.hardwareId);
  // An older runner does not say it can, and a sandbox cannot.
  const connectPhone = status.phoneConnect ? () => setConnecting(true) : undefined;

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="device-pane">
      <DeviceToolbar
        onlineDevices={onlineDevices}
        selectedSerial={selectedSerial}
        activeDevice={activeDevice}
        activePhone={activePhone}
        live={live}
        showLogs={showLogs}
        onSelectSerial={setSelectedSerial}
        onRefresh={() => void refresh()}
        onConnectPhone={connectPhone}
        onToggleLive={() => setLive((v) => !v)}
        onToggleLogs={() => setShowLogs((v) => !v)}
        onStop={() => void handleStop()}
      />
      <PhoneProblems inset problems={status.phoneProblems ?? []} />
      <PhoneHelperNotice phone={activePhone} onAnswered={() => void refresh()} />
      <KnownPhones
        phones={status.phones ?? []}
        onConnected={showPhone}
        onForgotten={() => void refresh()}
      />
      {status.reservations && (
        <DeviceReservationsSection
          reservations={status.reservations}
          onChanged={() => void refresh()}
        />
      )}
      {activeDevice ? (
        <ActiveDevice serial={activeDevice.serial} live={live} showLogs={showLogs} />
      ) : (
        <AvdLauncherList
          avds={status.avds}
          coldBootAvds={status.coldBootAvds}
          startingAvd={startingAvd}
          onStart={handleStartAvd}
          onConnectPhone={connectPhone}
        />
      )}
      <ConnectPhoneDialog open={connecting} onOpenChange={setConnecting} onConnected={showPhone} />
    </div>
  );
}
