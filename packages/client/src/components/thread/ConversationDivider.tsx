import type { ComponentProps } from 'react';

import { cn } from '@/lib/utils';

/** A thin rule across the conversation, with what it marks in the middle. */
export function ConversationDivider({ className, children, ...props }: ComponentProps<'div'>) {
  return (
    <div
      role="separator"
      className={cn('text-muted-foreground/70 flex items-center gap-3 py-1 text-xs', className)}
      {...props}
    >
      <span className="bg-border h-px flex-1" />
      {children}
      <span className="bg-border h-px flex-1" />
    </div>
  );
}

/** The class of a divider's label: its icon and its text. */
export const CONVERSATION_DIVIDER_LABEL = 'flex shrink-0 cursor-default items-center gap-1.5';
