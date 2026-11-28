import { ArrowUpRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

const ARROW_VIEW_SIZE = 14;
const ARROW_VIEW_BOX = `5 5 ${ARROW_VIEW_SIZE} ${ARROW_VIEW_SIZE}`;
const ARROW_STROKE_WIDTH = (2 * ARROW_VIEW_SIZE) / 24;

/**
 * The external link arrow beside a PR or issue chip: the chip opens funny's own
 * view, this arrow opens the item on GitHub. It takes the chip's text color
 * (`text-current`), so set the color on a parent or through `className`.
 */
export function GitHubExternalLink({
  url,
  iconClassName,
  className,
  'data-testid': testId,
}: {
  url: string;
  iconClassName?: string;
  className?: string;
  'data-testid'?: string;
}) {
  const { t } = useTranslation();
  const label = t('githubItemViewer.openOnGithub', 'Open on GitHub');
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          className={cn(
            'focus-visible:ring-ring inline-flex shrink-0 items-center rounded-sm text-current opacity-70 hover:opacity-100 focus-visible:ring-1 focus-visible:outline-none',
            className,
          )}
          aria-label={label}
          data-testid={testId}
        >
          <ArrowUpRight
            className={cn('icon-xs', iconClassName)}
            // Lucide draws this arrow in 10 of its 24 units, so at the chip's
            // icon size it looked half the size of the state icon beside it
            // (a circle that fills ~20). Crop the view to the glyph and keep
            // the stroke as thick as the other icons' (2 per 24 units).
            viewBox={ARROW_VIEW_BOX}
            strokeWidth={ARROW_STROKE_WIDTH}
            aria-hidden="true"
          />
        </a>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}
