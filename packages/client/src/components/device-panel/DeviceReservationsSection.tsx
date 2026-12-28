import type {
  DeviceLinePlace,
  DeviceReservation,
  DeviceReservations,
} from '@funny/shared/device-reservations';
import { isIosDevice } from '@funny/shared/ios-device';
import { Unplug, X } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { WithTooltip } from '@/components/ui/tooltip';
import { deviceApi } from '@/lib/api/device';
import { buildThreadPath } from '@/navigation/thread-paths';

/** One thread that holds a device or waits for one, with the user's way to end that. */
function ReservationRow({
  threadId,
  title,
  lead,
  detail,
  action,
  testId,
}: {
  threadId: string;
  title: string;
  lead: ReactNode;
  detail?: string;
  action: { label: string; icon: typeof X; run: () => ReturnType<typeof deviceApi.release> };
  testId: string;
}) {
  const [busy, setBusy] = useState(false);
  const Icon = action.icon;
  const handleClick = async () => {
    setBusy(true);
    const res = await action.run();
    setBusy(false);
    if (res.isErr()) toast.error(res.error.message);
  };
  return (
    <li className="flex min-w-0 items-center gap-2 text-xs" data-testid={testId}>
      {lead}
      <Link
        to={buildThreadPath({ id: threadId })}
        className="min-w-0 flex-1 truncate hover:underline"
        data-testid={`${testId}-thread`}
      >
        {title}
      </Link>
      {detail && <span className="text-muted-foreground shrink-0">{detail}</span>}
      <WithTooltip label={action.label}>
        <Button
          variant="ghost"
          size="icon-2xs"
          disabled={busy}
          onClick={() => void handleClick()}
          aria-label={action.label}
          data-testid={`${testId}-end`}
        >
          <Icon className="icon-xs" />
        </Button>
      </WithTooltip>
    </li>
  );
}

/** An iOS device by its name: its UDID is long and says nothing. */
function DeviceName({ serial, name }: { serial: string; name: string | null }) {
  if (!isIosDevice(serial)) {
    return <span className="text-muted-foreground shrink-0 font-mono">{serial}</span>;
  }
  return <span className="text-muted-foreground max-w-1/2 truncate">{name ?? 'iPhone'}</span>;
}

function HeldDevice({ lease, onChanged }: { lease: DeviceReservation; onChanged: () => void }) {
  const { t } = useTranslation();
  const details: Partial<Record<DeviceReservation['state'], string>> = {
    starting: t('devicePanel.reservationStarting', 'Starting…'),
    releasing: t('devicePanel.reservationReleasing', 'Stopping…'),
  };
  return (
    <ReservationRow
      threadId={lease.threadId}
      title={lease.title}
      lead={<DeviceName serial={lease.serial} name={lease.avd} />}
      detail={details[lease.state]}
      action={{
        label: lease.startedForAgent
          ? t(
              'devicePanel.releaseAndStop',
              'Release: stops this emulator, the next thread gets one',
            )
          : t('devicePanel.release', 'Release: another thread may use this device'),
        icon: Unplug,
        run: () => deviceApi.release(lease.serial).map(notify(onChanged)),
      }}
      testId={`device-reservation-${lease.serial}`}
    />
  );
}

function WaitingThread({
  place,
  position,
  onChanged,
}: {
  place: DeviceLinePlace;
  position: number;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ReservationRow
      threadId={place.threadId}
      title={place.title}
      lead={<span className="text-muted-foreground shrink-0 tabular-nums">{position}.</span>}
      action={{
        label: t('devicePanel.leaveLine', 'Take this thread out of the line'),
        icon: X,
        run: () => deviceApi.leaveLine(place.threadId).map(notify(onChanged)),
      }}
      testId={`device-line-${place.threadId}`}
    />
  );
}

/** Pass a result on after telling the panel to look again. */
function notify(onChanged: () => void) {
  return <T,>(value: T): T => {
    onChanged();
    return value;
  };
}

/**
 * Which threads use this machine's devices and which ones wait for an emulator
 * (openspec `device-emulator-queue`). Shows nothing while no agent uses a device.
 */
export function DeviceReservationsSection({
  reservations: { leases, line, running, limit },
  onChanged,
}: {
  reservations: DeviceReservations;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  if (leases.length === 0 && line.length === 0) return null;
  return (
    <div
      className="border-border flex max-h-40 shrink-0 flex-col gap-1.5 overflow-y-auto border-b px-2 py-1.5"
      data-testid="device-reservations"
    >
      <div className="text-muted-foreground flex items-center justify-between gap-2 text-xs">
        <span className="font-medium">{t('devicePanel.inUseBy', 'In use by')}</span>
        <span className="tabular-nums" data-testid="device-emulator-count">
          {t('devicePanel.emulatorCount', 'Emulators: {{running}} of {{limit}}', {
            running,
            limit,
          })}
        </span>
      </div>
      {leases.length > 0 && (
        <ul className="flex flex-col gap-0.5">
          {leases.map((lease) => (
            <HeldDevice key={lease.serial} lease={lease} onChanged={onChanged} />
          ))}
        </ul>
      )}
      {line.length > 0 && (
        <>
          <span className="text-muted-foreground text-xs font-medium">
            {t('devicePanel.inLine', 'Waiting for an emulator')}
          </span>
          <ol className="flex flex-col gap-0.5" data-testid="device-line">
            {line.map((place, index) => (
              <WaitingThread
                key={place.threadId}
                place={place}
                position={index + 1}
                onChanged={onChanged}
              />
            ))}
          </ol>
        </>
      )}
    </div>
  );
}
