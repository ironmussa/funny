import type { EmulatorStartOptions } from '@funny/shared/emulator-controls';
import type { IosSimulator } from '@funny/shared/ios-device';
import { Play, Smartphone, TabletSmartphone } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { AvdStartMenu } from '@/components/device-panel/AvdStartMenu';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';

/** No AVD: the stable default of an absent list. */
const NO_AVDS: readonly string[] = [];
const NO_SIMULATORS: readonly IosSimulator[] = [];

/** The simulators this runner can start: one that is on is a device already. */
function startableOf(avds: readonly string[], simulators: readonly IosSimulator[]) {
  return [
    ...avds.map((name) => ({ name, simulator: false })),
    ...simulators.flatMap(({ label, state }) =>
      state === 'shutdown' ? [{ name: label, simulator: true }] : [],
    ),
  ];
}

/** The AVDs and iOS simulators to start when no device is shown, and the way to connect a phone. */
export function AvdLauncherList({
  avds,
  coldBootAvds = NO_AVDS,
  simulators = NO_SIMULATORS,
  startingAvd,
  onStart,
  onConnectPhone,
}: {
  avds: readonly string[];
  coldBootAvds?: readonly string[];
  /** Those of a Mac with Xcode. */
  simulators?: readonly IosSimulator[];
  startingAvd: string | null;
  /** Absent when this runner cannot connect a phone. */
  onConnectPhone?: () => void;
  onStart: (avd: string, options?: EmulatorStartOptions) => void;
}) {
  const { t } = useTranslation();
  const connectPhone = onConnectPhone && (
    <Button
      variant="outline"
      size="xs"
      onClick={onConnectPhone}
      data-testid="device-empty-connect-phone"
    >
      <TabletSmartphone className="icon-xs" />
      {t('devicePanel.phone.connect')}
    </Button>
  );
  const startable = startableOf(avds, simulators);
  if (startable.length === 0) {
    return (
      <EmptyState
        icon={Smartphone}
        fill
        title={t('devicePanel.noDevicesTitle', 'No devices connected')}
        description={t(
          'devicePanel.noDevicesDesc',
          'Connect a phone with USB Debugging or create an AVD in Android Studio Device Manager.',
        )}
        action={connectPhone}
        testId="device-pane-empty"
      />
    );
  }
  return (
    <div
      className="flex min-h-0 flex-1 flex-col items-center [justify-content:safe_center] gap-3 overflow-y-auto p-4"
      data-testid="device-avd-list"
    >
      <Smartphone className="text-muted-foreground size-8 opacity-40" />
      <p className="text-muted-foreground text-xs">
        {simulators.length > 0
          ? t('devicePanel.pickAvdOrSimulator')
          : t('devicePanel.pickAvd', 'Start an Android Virtual Device or connect a physical phone')}
      </p>
      <div className="flex w-full max-w-xs flex-col gap-1.5">
        {startable.map(({ name: avd, simulator }) => (
          <div
            key={avd}
            className="border-border flex items-center justify-between rounded-md border px-2.5 py-1.5"
          >
            <span className="truncate font-mono text-xs">{avd}</span>
            <div className="flex shrink-0 items-center gap-0.5">
              <Button
                variant="secondary"
                size="xs"
                onClick={() => onStart(avd)}
                disabled={startingAvd !== null}
                data-testid={`device-start-avd-${avd}`}
              >
                <Play className="icon-xs" />
                {startingAvd === avd
                  ? t('devicePanel.starting', 'Starting…')
                  : t('devicePanel.start', 'Start')}
              </Button>
              {!simulator && (
                <AvdStartMenu
                  avd={avd}
                  alwaysCold={coldBootAvds.includes(avd)}
                  disabled={startingAvd !== null}
                  onStart={onStart}
                />
              )}
            </div>
          </div>
        ))}
      </div>
      {connectPhone}
    </div>
  );
}
