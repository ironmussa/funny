import type { EmulatorStartOptions } from '@funny/shared/emulator-controls';
import { Play, Smartphone, TabletSmartphone } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { AvdStartMenu } from '@/components/device-panel/AvdStartMenu';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';

/** No AVD: the stable default of an absent list. */
const NO_AVDS: readonly string[] = [];

/** The AVDs to start when no device is shown, and the way to connect a phone. */
export function AvdLauncherList({
  avds,
  coldBootAvds = NO_AVDS,
  startingAvd,
  onStart,
  onConnectPhone,
}: {
  avds: readonly string[];
  coldBootAvds?: readonly string[];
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
  if (avds.length === 0) {
    return (
      <EmptyState
        icon={Smartphone}
        fill
        title={t('devicePanel.noDevicesTitle', 'No Android devices connected')}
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
      className="flex flex-1 flex-col items-center justify-center gap-3 p-4"
      data-testid="device-avd-list"
    >
      <Smartphone className="text-muted-foreground size-8 opacity-40" />
      <p className="text-muted-foreground text-xs">
        {t('devicePanel.pickAvd', 'Start an Android Virtual Device or connect a physical phone')}
      </p>
      <div className="flex w-full max-w-xs flex-col gap-1.5">
        {avds.map((avd) => (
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
              <AvdStartMenu
                avd={avd}
                alwaysCold={coldBootAvds.includes(avd)}
                disabled={startingAvd !== null}
                onStart={onStart}
              />
            </div>
          </div>
        ))}
      </div>
      {connectPhone}
    </div>
  );
}
