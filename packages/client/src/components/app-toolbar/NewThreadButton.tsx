import { SquarePen } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useNewThreadAction } from '@/components/app-toolbar/new-thread-action';
import { ToolbarTip } from '@/components/app-toolbar/ToolbarTip';
import { Button } from '@/components/ui/button';
import { useViewSwitch } from '@/hooks/use-view-switch';

/** Starts a thread the way the shown view does, or in the grid (`new-thread-action.ts`). */
export function NewThreadButton() {
  const { t } = useTranslation();
  const { open } = useViewSwitch();
  const label = t('sidebar.newThread', 'New thread');
  const start = () => {
    const { run } = useNewThreadAction.getState();
    if (run) {
      run();
      return;
    }
    useNewThreadAction.setState({ waitingForGrid: true });
    open('grid');
  };
  return (
    <ToolbarTip label={label}>
      <Button
        variant="muted"
        size="icon-sm"
        data-testid="sidebar-new-thread"
        aria-label={label}
        onClick={start}
      >
        <SquarePen className="icon-base" />
      </Button>
    </ToolbarTip>
  );
}
