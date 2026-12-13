import { PanelRightClose, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { ShortcutHint } from '@/components/ui/kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

import { openLauncher, setWorkbenchShown } from './workbench-controller';

/**
 * The right workbench's own tab-bar actions (openspec `unified-tool-workbench`):
 * `+` opens a New tab (the launcher), the other hides the workbench, keeping
 * its tabs. The header's toggle shows it again.
 */
export function WorkbenchHeaderActions() {
  const { t } = useTranslation();
  const newTab = t('workbench.newTab', 'New tab');
  const hide = t('workbench.hide', 'Hide tools');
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
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="muted"
            size="strip"
            aria-label={hide}
            onClick={() => setWorkbenchShown(false)}
            data-testid="workbench-hide"
          >
            <PanelRightClose className="icon-sm" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          <ShortcutHint label={hide} keys={['Ctrl', 'Alt', 'B']} />
        </TooltipContent>
      </Tooltip>
    </div>
  );
}
