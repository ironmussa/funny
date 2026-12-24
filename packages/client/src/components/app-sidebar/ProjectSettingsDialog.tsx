import { normalizeSearchText } from '@funny/shared/lib/text-search';
import { FolderOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { colorFromName } from '@/components/ui/project-chip';
import { useProjects } from '@/data/projects/hooks';
import { createClientLogger } from '@/lib/client-logger';
import { useUIStore } from '@/stores/ui-store';

/** Matches a part of the name or the path, whatever its case and accents. */
const matches = (value: string, search: string) =>
  normalizeSearchText(value).includes(normalizeSearchText(search.trim())) ? 1 : 0;

const log = createClientLogger('project-settings-dialog');

/**
 * The way to a project's settings, opened from the user's menu: a searchable
 * list of the projects, whose choice opens that project's settings. It only
 * opens settings, never filters what the views show (that is the project
 * filter in each view's header, or Ctrl+K).
 */
export function ProjectSettingsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const projects = useProjects();

  const openSettings = (projectId: string) => {
    log.info('project_settings.open', { projectId });
    onOpenChange(false);
    useUIStore.getState().openProjectSettings(projectId, 'general');
  };

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} filter={matches}>
      <CommandInput
        data-testid="app-sidebar-project-settings-search"
        placeholder={t('sidebar.searchProjects', 'Search projects…')}
      />
      <CommandList>
        <CommandEmpty>{t('commandPalette.noResults')}</CommandEmpty>
        <CommandGroup heading={t('sidebar.configureProject', 'Configure project')}>
          {projects.map((project) => (
            <CommandItem
              key={project.id}
              value={`${project.name} ${project.path}`}
              data-testid={`app-sidebar-project-settings-${project.id}`}
              onSelect={() => openSettings(project.id)}
            >
              <FolderOpen
                className="icon-base shrink-0 text-[color:var(--project-icon-color)]"
                style={{ '--project-icon-color': project.color || colorFromName(project.name) }}
              />
              <span className="truncate">{project.name}</span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
