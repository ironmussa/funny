import type { LucideIcon } from 'lucide-react';

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/**
 * Where a thread or a factory run belongs, as one small icon: its project's
 * folder in the project's color, or a cloud for a sandbox. The name is in the
 * tooltip.
 */
export function PlaceIcon({
  testId,
  icon: Icon,
  label,
  color,
}: {
  testId: string;
  icon: LucideIcon;
  label: string;
  color?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid={testId}
          className={cn(
            'flex shrink-0 items-center leading-none',
            // Solid in its color, as the project's icon in the list's headers.
            color
              ? 'text-[color:var(--project-color)] [&>svg]:fill-current'
              : 'text-muted-foreground',
          )}
          style={color ? { '--project-color': color } : undefined}
        >
          <Icon className="icon-xs" aria-hidden="true" />
          <span className="sr-only">{label}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}
