import { PanelRight, PanelRightClose } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { ShortcutHint } from '@/components/ui/kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useActiveView } from '@/hooks/use-active-view';
import { useWorkbenchStore } from '@/stores/workbench-store';

import { toggleWorkbench } from './workbench-controller';

/**
 * Shows or hides the right workbench (openspec `unified-tool-workbench`), in
 * the thread's header and in a board view's header. It replaces the tool
 * rail: tools open from the workbench's `+`, their shortcuts and menus.
 * Absent in a single view and on the mobile layout.
 */
export function WorkbenchToggle({ testId = 'workbench-toggle' }: { testId?: string }) {
  const { t } = useTranslation();
  const enabled = useWorkbenchStore((s) => s.enabled);
  const shown = useWorkbenchStore((s) => s.shown);
  const composed = useActiveView().def.kind === 'composed';
  if (!enabled || !composed) return null;
  const label = shown ? t('workbench.hide', 'Hide tools') : t('workbench.show', 'Show tools');
  const Icon = shown ? PanelRightClose : PanelRight;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="muted"
          size="icon-sm"
          aria-label={label}
          aria-pressed={shown}
          onClick={toggleWorkbench}
          data-testid={testId}
        >
          <Icon className="icon-base" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        <ShortcutHint label={label} keys={['Ctrl', 'Alt', 'B']} />
      </TooltipContent>
    </Tooltip>
  );
}
