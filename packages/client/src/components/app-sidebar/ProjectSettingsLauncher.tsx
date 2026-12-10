import { normalizeSearchText } from '@funny/shared/lib/text-search';
import { FolderCog, FolderOpen } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { colorFromName } from '@/components/ui/project-chip';
import { SidebarMenuButton } from '@/components/ui/sidebar';
import { useProjects } from '@/data/projects/hooks';
import { createClientLogger } from '@/lib/client-logger';
import { buildPath } from '@/lib/url';

const log = createClientLogger('project-settings-launcher');

/** How many projects the list renders at once; the search narrows the rest. */
const MAX_SHOWN = 50;

/**
 * The global sidebar's way to a project's settings: a button that opens a
 * list of the projects, and a choice opens that project's settings. It only
 * opens settings, never filters what the views show (that is the project
 * filter in each view's header, or Ctrl+K).
 */
export function ProjectSettingsLauncher() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const projects = useProjects();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const label = t('sidebar.projectSettings', 'Project settings');

  const shown = useMemo(() => {
    const query = normalizeSearchText(search.trim());
    const matching = query
      ? projects.filter(
          (p) =>
            normalizeSearchText(p.name).includes(query) ||
            normalizeSearchText(p.path).includes(query),
        )
      : projects;
    return matching.slice(0, MAX_SHOWN);
  }, [projects, search]);

  const openSettings = (projectId: string) => {
    log.info('project_settings.open', { projectId });
    setOpen(false);
    navigate(buildPath(`/projects/${projectId}/settings/general`));
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch('');
      }}
    >
      <PopoverTrigger asChild>
        <SidebarMenuButton
          tooltip={label}
          data-testid="app-sidebar-project-settings"
          aria-haspopup="listbox"
          aria-expanded={open}
        >
          <FolderCog />
          <span>{label}</span>
        </SidebarMenuButton>
      </PopoverTrigger>
      <PopoverContent side="right" align="end" padding="none" className="w-72">
        <Command shouldFilter={false}>
          <CommandInput
            data-testid="app-sidebar-project-settings-search"
            placeholder={t('sidebar.searchProjects', 'Search projects…')}
            value={search}
            onValueChange={setSearch}
          />
          <CommandList>
            <CommandEmpty>{t('commandPalette.noResults')}</CommandEmpty>
            {shown.length > 0 && (
              <CommandGroup heading={t('sidebar.configureProject', 'Configure project')}>
                {shown.map((project) => (
                  <CommandItem
                    key={project.id}
                    value={`${project.name} ${project.path}`}
                    data-testid={`app-sidebar-project-settings-${project.id}`}
                    onSelect={() => openSettings(project.id)}
                  >
                    <FolderOpen
                      className="icon-base shrink-0 text-[color:var(--project-icon-color)]"
                      style={{
                        '--project-icon-color': project.color || colorFromName(project.name),
                      }}
                    />
                    <span className="truncate">{project.name}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
