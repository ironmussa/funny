import { ZoomIn, ZoomOut } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { WithTooltip } from '@/components/ui/tooltip';
import { deviceApi } from '@/lib/api/device';

const ZOOM = { in: 1.6, out: 0.625 } as const;
type Direction = keyof typeof ZOOM;

/**
 * Zoom on a phone: a whole pinch at the center of its screen. The mouse has one
 * finger there; on an emulator Ctrl+drag already pinches live.
 */
export function PhoneZoom({
  serial,
  helperStays = false,
}: {
  serial: string;
  /** The user keeps the helper app on the phone: a zoom installs nothing. */
  helperStays?: boolean;
}) {
  const { t } = useTranslation();
  /** The gesture being played; it takes a few seconds, one at a time. */
  const [playing, setPlaying] = useState<Direction | null>(null);

  const zoom = async (direction: Direction) => {
    setPlaying(direction);
    const res = await deviceApi.input({ serial, action: 'pinch', scale: ZOOM[direction] });
    setPlaying(null);
    if (res.isErr()) toast.error(res.error.message);
  };

  const hint = t(
    'devicePanel.zoomHelperHint',
    'The first time, funny puts a small helper app on the phone, and Google Play Protect may ask you there. funny removes it when you stop using the zoom.',
  );
  const buttons = [
    { direction: 'out', Icon: ZoomOut, label: t('devicePanel.zoomOut', 'Zoom out') },
    { direction: 'in', Icon: ZoomIn, label: t('devicePanel.zoomIn', 'Zoom in') },
  ] as const;

  return buttons.map(({ direction, Icon, label }) => (
    <WithTooltip key={direction} label={helperStays ? label : `${label}. ${hint}`}>
      <Button
        variant="ghost"
        size="icon-xs"
        disabled={playing !== null}
        onClick={() => void zoom(direction)}
        aria-label={label}
        data-testid={`device-zoom-${direction}`}
      >
        {playing === direction ? <Spinner size="xs" /> : <Icon className="icon-xs" />}
      </Button>
    </WithTooltip>
  ));
}
