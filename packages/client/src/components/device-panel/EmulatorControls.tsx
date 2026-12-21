import {
  type EmulatorControlBody,
  type EmulatorState,
  NETWORK_PROFILE_IDS,
  type NetworkProfile,
} from '@funny/shared/emulator-controls';
import { History, RotateCw, Save, Signal, SignalLow, Trash2, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger, WithTooltip } from '@/components/ui/tooltip';
import { useTooltipMenu } from '@/hooks/use-tooltip-menu';
import { deviceApi } from '@/lib/api/device';
import { createClientLogger } from '@/lib/client-logger';

const log = createClientLogger('device-panel');

/** A snapshot name from the time it is saved: `funny-20261221-153042`. */
function snapshotNameAt(date: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const day = `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}`;
  return `funny-${day}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}

interface EmulatorControlsState {
  state: EmulatorState | null;
  /** The action running now; one at a time. */
  busy: EmulatorControlBody | null;
  run: (body: EmulatorControlBody) => Promise<boolean>;
}

function useEmulatorControls(serial: string): EmulatorControlsState {
  // Kept with its emulator, so another one shows nothing until its own state arrives.
  const [read, setRead] = useState<{ serial: string; state: EmulatorState } | null>(null);
  const [busy, setBusy] = useState<EmulatorControlBody | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void deviceApi.emulatorState(serial, controller.signal).then((res) => {
      if (controller.signal.aborted) return;
      if (res.isOk()) setRead({ serial, state: res.value });
      else log.warn('Could not read the emulator state', { serial, error: res.error.message });
    });
    return () => controller.abort();
  }, [serial]);

  const run = useCallback(async (body: EmulatorControlBody) => {
    setBusy(body);
    const res = await deviceApi.emulatorControl(body);
    setBusy(null);
    if (res.isErr()) {
      toast.error(res.error.message);
      return false;
    }
    setRead({ serial: body.serial, state: res.value });
    return true;
  }, []);

  return { state: read?.serial === serial ? read.state : null, busy, run };
}

function NetworkMenu({
  serial,
  network,
  disabled,
  run,
}: {
  serial: string;
  network: NetworkProfile | 'custom' | null;
  disabled: boolean;
  run: EmulatorControlsState['run'];
}) {
  const { t } = useTranslation();
  const menu = useTooltipMenu();
  const names: Record<NetworkProfile, string> = {
    full: t('devicePanel.networkFull', 'No limit'),
    lte: t('devicePanel.networkLte', '4G (LTE)'),
    umts: t('devicePanel.networkUmts', '3G'),
    edge: t('devicePanel.networkEdge', 'EDGE'),
    gprs: t('devicePanel.networkGprs', 'GPRS (2G)'),
  };
  const hints: Record<NetworkProfile, string> = {
    full: t('devicePanel.networkFullHint', 'As fast as the computer'),
    lte: t('devicePanel.networkLteHint', '173 Mbps'),
    umts: t('devicePanel.networkUmtsHint', '384 kbps, 35–200 ms'),
    edge: t('devicePanel.networkEdgeHint', '474 kbps, 80–400 ms'),
    gprs: t('devicePanel.networkGprsHint', '58 kbps, 35–200 ms'),
  };
  const slowed = network !== null && network !== 'full';
  const current = network === null || network === 'custom' ? null : names[network];
  const label = t('devicePanel.network', 'Network speed');
  return (
    <DropdownMenu {...menu.menuProps}>
      <Tooltip {...menu.tooltipProps}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant={slowed ? 'secondary' : 'ghost'}
              size="icon-xs"
              disabled={disabled}
              aria-label={label}
              data-testid="device-emulator-network"
            >
              {slowed ? <SignalLow className="icon-xs" /> : <Signal className="icon-xs" />}
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">{current ? `${label}: ${current}` : label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" size="xs" {...menu.contentProps}>
        <DropdownMenuLabel size="xs">{label}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={network ?? undefined}
          onValueChange={(value) => {
            const profile = NETWORK_PROFILE_IDS.find((id) => id === value);
            if (profile) void run({ serial, action: 'network', profile });
          }}
        >
          {NETWORK_PROFILE_IDS.map((profile) => (
            <DropdownMenuRadioItem
              key={profile}
              value={profile}
              size="xs"
              closeOnClick
              data-testid={`device-network-${profile}`}
            >
              <span className="flex-1">{names[profile]}</span>
              <span className="text-muted-foreground ml-4">{hints[profile]}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SnapshotsPopover({
  serial,
  state,
  busy,
  run,
}: {
  serial: string;
  state: EmulatorState | null;
  busy: EmulatorControlBody | null;
  run: EmulatorControlsState['run'];
}) {
  const { t } = useTranslation();
  const menu = useTooltipMenu();
  const label = t('devicePanel.snapshots', 'Snapshots');
  const loading = (name: string) => busy?.action === 'snapshot-load' && busy.name === name;
  const snapshots = state?.snapshots ?? [];

  const save = async () => {
    const name = snapshotNameAt(new Date());
    if (await run({ serial, action: 'snapshot-save', name })) {
      toast.success(t('devicePanel.snapshotSaved', 'Saved snapshot {{name}}', { name }));
    }
  };
  const load = async (name: string) => {
    if (await run({ serial, action: 'snapshot-load', name })) {
      toast.success(t('devicePanel.snapshotLoaded', 'Back to snapshot {{name}}', { name }));
    }
  };

  return (
    <Popover {...menu.menuProps}>
      <Tooltip {...menu.tooltipProps}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              disabled={state === null}
              aria-label={label}
              data-testid="device-emulator-snapshots"
            >
              <History className="icon-xs" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">{label}</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" padding="sm" className="w-72" {...menu.contentProps}>
        <div className="flex items-center justify-between gap-2 pb-2">
          <span className="text-xs font-semibold">{label}</span>
          <Button
            variant="secondary"
            size="xs"
            disabled={busy !== null}
            onClick={() => void save()}
            data-testid="device-snapshot-save"
          >
            {busy?.action === 'snapshot-save' ? (
              <Spinner size="xs" />
            ) : (
              <Save className="icon-xs" />
            )}
            {t('devicePanel.snapshotSave', 'Save now')}
          </Button>
        </div>
        {snapshots.length === 0 ? (
          <p className="text-muted-foreground text-xs" data-testid="device-snapshots-empty">
            {t(
              'devicePanel.snapshotsEmpty',
              'No snapshots yet. Save one to come back to this exact moment later.',
            )}
          </p>
        ) : (
          <ul className="flex flex-col gap-1" data-testid="device-snapshot-list">
            {snapshots.map((snapshot) => (
              <li
                key={snapshot.name}
                className="flex items-center gap-1 rounded-sm px-1 py-0.5"
                data-testid={`device-snapshot-${snapshot.name}`}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-xs">{snapshot.name}</p>
                  <p className="text-muted-foreground text-2xs">{snapshot.savedAt}</p>
                </div>
                <WithTooltip label={t('devicePanel.snapshotLoad', 'Go back to this snapshot')}>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={busy !== null}
                    onClick={() => void load(snapshot.name)}
                    aria-label={t('devicePanel.snapshotLoad', 'Go back to this snapshot')}
                    data-testid={`device-snapshot-load-${snapshot.name}`}
                  >
                    {loading(snapshot.name) ? <Spinner size="xs" /> : <Undo2 className="icon-xs" />}
                  </Button>
                </WithTooltip>
                <WithTooltip label={t('devicePanel.snapshotDelete', 'Delete this snapshot')}>
                  <Button
                    variant="ghost-destructive"
                    size="icon-xs"
                    disabled={busy !== null}
                    onClick={() =>
                      void run({ serial, action: 'snapshot-delete', name: snapshot.name })
                    }
                    aria-label={t('devicePanel.snapshotDelete', 'Delete this snapshot')}
                    data-testid={`device-snapshot-delete-${snapshot.name}`}
                  >
                    <Trash2 className="icon-xs" />
                  </Button>
                </WithTooltip>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * The running emulator's controls in the Device panel's toolbar: turn the
 * screen, snapshots of its whole state, and a slower network. A phone has
 * none (no console): the toolbar shows these for an emulator only.
 */
export function EmulatorControls({ serial }: { serial: string }) {
  const { t } = useTranslation();
  const { state, busy, run } = useEmulatorControls(serial);
  const rotateLabel = t('devicePanel.rotate', 'Rotate the screen');
  return (
    <>
      <WithTooltip label={rotateLabel}>
        <Button
          variant="ghost"
          size="icon-xs"
          disabled={busy !== null}
          onClick={() => void run({ serial, action: 'rotate' })}
          aria-label={rotateLabel}
          data-testid="device-emulator-rotate"
        >
          <RotateCw className="icon-xs" />
        </Button>
      </WithTooltip>
      <SnapshotsPopover serial={serial} state={state} busy={busy} run={run} />
      <NetworkMenu
        serial={serial}
        network={state?.network ?? null}
        disabled={state === null || busy !== null}
        run={run}
      />
    </>
  );
}
