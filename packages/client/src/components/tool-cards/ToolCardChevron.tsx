import { ChevronRight } from 'lucide-react';

import { cn } from '@/lib/utils';

/** The open / closed arrow of a tool card's header: right after the card's name, before its summary. */
export function ToolCardChevron({ expanded }: { expanded: boolean }) {
  return (
    <ChevronRight
      className={cn('icon-sm shrink-0 text-muted-foreground', expanded && 'rotate-90')}
    />
  );
}
