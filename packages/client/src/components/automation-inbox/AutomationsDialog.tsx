import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  AUTOMATION_STATUSES,
  type AutomationStatus,
} from '@/components/automation-settings/automation-filter';
import { AutomationSettings } from '@/components/AutomationSettings';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { SearchBar } from '@/components/ui/search-bar';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useProjects } from '@/data/projects/hooks';

const ALL_PROJECTS = '__all__';

interface BodyProps {
  /** The project it opens on; every project when absent, or not one of the user's. */
  projectId: string | null;
  onClose: () => void;
}

/**
 * The user's automations (search, project, create, and the list) in a popup over
 * the inbox, as the thread search's (`ThreadSearchDialog`). Its search, project
 * and status are its own: the app's project scope does not change.
 */
export function AutomationsDialog({ open, projectId, onClose }: BodyProps & { open: boolean }) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        flush
        className="flex h-[90vh] w-[95vw] max-w-7xl flex-col overflow-hidden"
        data-testid="automations-dialog"
      >
        <DialogTitle className="sr-only">{t('automationInbox.manage')}</DialogTitle>
        {open && <AutomationsBody projectId={projectId} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function AutomationsBody({ projectId, onClose }: BodyProps) {
  const { t } = useTranslation();
  const projects = useProjects();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<AutomationStatus>('all');
  const [picked, setPicked] = useState<string | null>(null);
  const project = projects.find((p) => p.id === (picked ?? projectId));

  return (
    <AutomationSettings
      projectId={project?.id ?? null}
      allProjects={!project}
      search={search}
      status={status}
      onLeave={onClose}
      layout={({ create, list }) => (
        <>
          <div className="border-border/50 flex flex-wrap items-center gap-2 border-b px-4 py-2">
            <SearchBar
              query={search}
              onQueryChange={setSearch}
              totalMatches={0}
              resultLabel=""
              onClose={search ? () => setSearch('') : undefined}
              placeholder={t('automationInbox.searchAutomation')}
              testIdPrefix="automations-search"
              variant="outline"
              className="w-72 shrink-0"
            />
            <div className="bg-border h-4 w-px" />
            <Select value={project?.id ?? ALL_PROJECTS} onValueChange={setPicked}>
              <SelectTrigger
                size="xs"
                className="w-[200px]"
                data-testid="automations-project"
                aria-label={t('allThreads.allProjects')}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_PROJECTS}>{t('allThreads.allProjects')}</SelectItem>
                {projects.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={status}
              onValueChange={(next) =>
                setStatus(AUTOMATION_STATUSES.find((value) => value === next) ?? 'all')
              }
            >
              <SelectTrigger
                size="xs"
                className="w-36"
                data-testid="automations-status"
                aria-label={t('automationInbox.enabled.label')}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {AUTOMATION_STATUSES.map((value) => (
                  <SelectItem key={value} value={value} data-testid={`automations-status-${value}`}>
                    {t(`automationInbox.enabled.${value}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="ml-auto">{create}</div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">{list}</div>
        </>
      )}
    />
  );
}
