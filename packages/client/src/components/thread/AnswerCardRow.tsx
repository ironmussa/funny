import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';

import { EVENT_CARD_DIVIDER, EVENT_CARD_TOGGLE } from './EventCard';

/** One collapsible row of a card that shows an agent's structured answer. */
export function AnswerCardRow({
  title,
  aside,
  actions,
  testId,
  defaultOpen,
  children,
}: {
  title: ReactNode;
  aside?: ReactNode;
  /** What the user can do about the row, on a line under its title. */
  actions?: ReactNode;
  testId: string;
  defaultOpen?: boolean;
  /** What the row opens to; without it the row is only its title. */
  children?: ReactNode;
}) {
  return (
    <Collapsible defaultOpen={defaultOpen}>
      <div className={cn(EVENT_CARD_DIVIDER, 'flex items-center gap-2 pr-3')}>
        <CollapsibleTrigger asChild disabled={!children}>
          <button
            type="button"
            className={cn(EVENT_CARD_TOGGLE, 'group min-w-0 flex-1 disabled:pointer-events-none')}
            data-testid={testId}
          >
            <ChevronRight className="icon-xs text-muted-foreground shrink-0 transition-transform group-disabled:invisible group-data-[state=open]:rotate-90" />
            {title}
          </button>
        </CollapsibleTrigger>
        {aside}
      </div>
      {actions}
      <CollapsibleContent>
        <div className="px-3 pb-2 pl-8">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}
