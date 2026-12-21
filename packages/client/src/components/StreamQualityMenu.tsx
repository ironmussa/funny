import { STREAM_QUALITIES, type StreamQuality } from '@funny/shared/stream-quality';
import { Check, Gauge } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button, type ButtonProps } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useTooltipMenu } from '@/hooks/use-tooltip-menu';
import { cn } from '@/lib/utils';
import {
  type StreamSource,
  useStreamQuality,
  useStreamQualityStore,
} from '@/stores/stream-quality-store';

/**
 * The picture quality menu of a live stream, the same in the Browser, Desktop
 * and Device panels: Auto, High or Data saver, saved per stream on this device
 * (`stream-quality-store`). What a level means in pixels, frames and bitrate is
 * the runner's, so a panel only says it in a few words (`hints`).
 */
export function StreamQualityMenu({
  source,
  testIdPrefix,
  hints,
  variant = 'ghost',
  size = 'icon-xs',
  iconClassName = 'icon-xs',
}: {
  source: StreamSource;
  /** `<prefix>-stream-quality-menu` and `<prefix>-stream-quality-<level>`. */
  testIdPrefix: string;
  /** What each level means for this stream, when the general words do not say it. */
  hints?: Record<StreamQuality, string>;
  variant?: ButtonProps['variant'];
  size?: ButtonProps['size'];
  iconClassName?: string;
}) {
  const { t } = useTranslation();
  const chosen = useStreamQuality(source);
  const setQuality = useStreamQualityStore((state) => state.setQuality);
  const menu = useTooltipMenu();
  const label = t('streamQuality.label', 'Image quality');
  const names: Record<StreamQuality, string> = {
    auto: t('streamQuality.auto', 'Auto'),
    high: t('streamQuality.high', 'High'),
    saver: t('streamQuality.saver', 'Data saver'),
  };
  const words: Record<StreamQuality, string> = hints ?? {
    auto: t('streamQuality.autoHint', 'Balanced'),
    high: t('streamQuality.highHint', 'Sharper, more data'),
    saver: t('streamQuality.saverHint', 'Less data'),
  };
  return (
    <DropdownMenu {...menu.menuProps}>
      <Tooltip {...menu.tooltipProps}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant={variant}
              size={size}
              aria-label={label}
              data-testid={`${testIdPrefix}-stream-quality-menu`}
            >
              <Gauge className={iconClassName} />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">{`${label}: ${names[chosen]}`}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="start" size="xs" {...menu.contentProps}>
        <DropdownMenuLabel size="xs">{label}</DropdownMenuLabel>
        {STREAM_QUALITIES.map((quality) => {
          const selected = quality === chosen;
          return (
            <DropdownMenuItem
              key={quality}
              size="xs"
              onClick={() => setQuality(source, quality)}
              aria-checked={selected}
              role="menuitemradio"
              data-testid={`${testIdPrefix}-stream-quality-${quality}`}
            >
              <Check className={cn(!selected && 'invisible')} />
              <span className="flex-1">{names[quality]}</span>
              <span className="text-muted-foreground ml-4">{words[quality]}</span>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
