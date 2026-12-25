import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

import { openLauncher } from './workbench-controller';

/**
 * The right workbench's own tab-bar actions (openspec `unified-tool-workbench`):
 * `+` opens a New tab (the launcher). The workbench is shown and hidden from
 * the button at the top right corner (`PaneToggles`) or Ctrl+Alt+B.
 */
export function WorkbenchHeaderActions() {
  const { t } = useTranslation();
  const newTab = t('workbench.newTab', 'New tab');
  return (
    <div className="flex items-center">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="muted"
            size="strip"
            aria-label={newTab}
            onClick={openLauncher}
            data-testid="workbench-new-tab"
          >
            <Plus className="icon-sm" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{newTab}</TooltipContent>
      </Tooltip>
    </div>
  );
}
