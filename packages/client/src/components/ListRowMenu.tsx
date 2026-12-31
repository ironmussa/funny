import { MoreVertical } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { HoverTimeMenu } from '@/components/ui/hover-time-menu';
import { Spinner } from '@/components/ui/spinner';
import { keepKeysInside } from '@/lib/keep-keys-inside';
import { listRowActionBusyClassName, listRowActionClassName } from '@/lib/list-row-styles';
import { cn } from '@/lib/utils';

interface ListRowMenuProps {
  /** `data-testid` of the ⋮ trigger. */
  testId: string;
  /**
   * The row's date (relative time). When given, the ⋮ takes its place on hover,
   * as in the sidebar's thread rows (`HoverTimeMenu`), so the row reserves room
   * for one of them, not both.
   */
  time?: ReactNode;
  /** An action of the row is running: the trigger shows a spinner and stays on screen. */
  busy?: boolean;
  /** The menu's items (`DropdownMenuItem`, separators). */
  children: ReactNode;
}

/**
 * The ⋮ menu at the end of a review-pane list row (Stash, Worktrees, Actions,
 * PRs): every row action lives here. With a `time`, it swaps with the row's
 * date on hover; without one, it is hidden until the row is hovered. Clicks
 * and keys inside it never reach the row (which may open a detail or toggle a
 * collapsible). The row must carry the unnamed `group` class (`listRowClassName`).
 */
export function ListRowMenu({ testId, time, busy = false, children }: ListRowMenuProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const swaps = time !== undefined;

  const menu = (
    <DropdownMenu onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant={swaps ? 'muted' : 'ghost'}
          size="icon-xs"
          aria-label={t('review.moreActions', 'More actions')}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={keepKeysInside}
          // oxlint-disable shadcn/require-static-classes -- listRowActionClassName and listRowActionBusyClassName are static constants from list-row-styles
          className={
            swaps ? 'shrink-0' : cn(listRowActionClassName, busy && listRowActionBusyClassName)
          }
          // oxlint-enable shadcn/require-static-classes
          data-testid={testId}
        >
          {busy ? <Spinner size="sm" /> : <MoreVertical className="icon-sm" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="min-w-48"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={keepKeysInside}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  if (!swaps) return menu;
  return (
    <HoverTimeMenu
      time={<span className="text-muted-foreground text-2xs block tabular-nums">{time}</span>}
      open={open || busy}
      className="min-w-10 shrink-0"
    >
      {menu}
    </HoverTimeMenu>
  );
}
