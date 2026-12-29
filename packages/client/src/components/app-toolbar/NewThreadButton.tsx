import { SquarePen } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useStartNewThread } from '@/components/app-toolbar/new-thread-action';
import { ToolbarTip } from '@/components/app-toolbar/ToolbarTip';
import { Button } from '@/components/ui/button';

/** Starts a thread the way the shown view does, or in the grid (`new-thread-action.ts`). */
export function NewThreadButton() {
  const { t } = useTranslation();
  const start = useStartNewThread();
  const label = t('sidebar.newThread', 'New thread');
  return (
    <ToolbarTip label={label}>
      <Button
        variant="muted"
        size="icon-sm"
        data-testid="sidebar-new-thread"
        aria-label={label}
        onClick={() => start()}
      >
        <SquarePen className="icon-base" />
      </Button>
    </ToolbarTip>
  );
}
