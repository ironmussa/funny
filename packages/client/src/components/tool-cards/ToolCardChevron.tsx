import { ChevronRight } from 'lucide-react';

import { cn } from '@/lib/utils';

import { TOOL_CARD_TONE } from './ToolCardHeaderParts';

/**
 * The open / closed arrow of a tool card's header: right after the card's name,
 * before its summary. A row without a name (`hideLabel`, inside an open group)
 * is named by its summary, so there the arrow comes after that one
 * (`TOOL_CARD_HEADER_END` keeps the time after both).
 */
export function ToolCardChevron({
  expanded,
  hideLabel = false,
}: {
  expanded: boolean;
  hideLabel?: boolean;
}) {
  return (
    <ChevronRight
      className={cn(
        'icon-sm shrink-0',
        TOOL_CARD_TONE,
        hideLabel && 'order-1',
        expanded && 'rotate-90',
      )}
    />
  );
}
