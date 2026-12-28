import { isIosDevice } from '@funny/shared/ios-device';
import { ArrowLeft, Circle, Hand, Power, Square, Volume1, Volume2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

interface HardwareButton {
  key: string;
  label: string;
  icon: typeof ArrowLeft;
}

/** What touches do, and the buttons of the device's own case. */
export function HardwareBar({ serial, onKey }: { serial: string; onKey: (key: string) => void }) {
  const { t } = useTranslation();
  // An iPhone has no back or recents button; its app switcher stands for the second.
  const androidButtons: HardwareButton[] = [
    { key: 'back', label: t('devicePanel.back', 'Back'), icon: ArrowLeft },
    { key: 'home', label: t('devicePanel.home', 'Home'), icon: Circle },
    { key: 'recents', label: t('devicePanel.recents', 'Recents'), icon: Square },
    { key: 'volume_down', label: t('devicePanel.volDown', 'Volume down'), icon: Volume1 },
    { key: 'volume_up', label: t('devicePanel.volUp', 'Volume up'), icon: Volume2 },
    { key: 'power', label: t('devicePanel.power', 'Power'), icon: Power },
  ];
  const iosButtons: HardwareButton[] = [
    { key: 'home', label: t('devicePanel.home', 'Home'), icon: Circle },
    { key: 'recents', label: t('devicePanel.appSwitcher'), icon: Square },
  ];
  const ios = isIosDevice(serial);
  const hardwareButtons = ios ? iosButtons : androidButtons;
  return (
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
          {ios
            ? t('devicePanel.iosGestureHelp')
            : t(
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
              onClick={() => onKey(key)}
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
  );
}
