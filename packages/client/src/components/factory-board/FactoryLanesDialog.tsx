import { Route } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { HeaderTool } from '@/components/view-header/HeaderTools';
import { useFactoryViewStore } from '@/stores/factory-view-store';

import { FactoryLanesPane } from './FactoryLanesPane';

/**
 * The factory's lanes, from its header: a button and the popup it opens over
 * the board, which has no workbench to hold them (`showsWorkbench`).
 */
export function FactoryLanesButton() {
  const { t } = useTranslation();
  const open = useFactoryViewStore((s) => s.lanesOpen);
  const setOpen = useFactoryViewStore((s) => s.setLanesOpen);
  const label = t('factoryView.factoryLanes', 'Factory lanes');
  return (
    <>
      <HeaderTool
        icon={Route}
        label={label}
        testId="factory-view-lanes-open"
        onClick={() => setOpen(true)}
      />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          flush
          className="flex h-[80vh] w-[95vw] max-w-3xl flex-col overflow-hidden"
          data-testid="factory-lanes-dialog"
        >
          <DialogTitle className="sr-only">{label}</DialogTitle>
          {open && <FactoryLanesPane />}
        </DialogContent>
      </Dialog>
    </>
  );
}
