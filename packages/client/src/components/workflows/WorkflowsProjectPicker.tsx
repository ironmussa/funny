import type { Project } from '@funny/shared';
import { normalizeSearchText } from '@funny/shared/lib/text-search';
import { FolderOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate } from 'react-router-dom';

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { colorFromName } from '@/components/ui/project-chip';
import { useProjects } from '@/data/projects/hooks';
import { useProjectScope } from '@/hooks/use-project-scope';
import { createClientLogger } from '@/lib/client-logger';
import { buildPath } from '@/lib/url';

const log = createClientLogger('workflows-project-picker');

/** Matches a part of the name or the path, whatever its case and accents. */
const matches = (value: string, search: string) =>
  normalizeSearchText(value).includes(normalizeSearchText(search.trim())) ? 1 : 0;

const workflowsPath = (projectId: string) => buildPath(`/projects/${projectId}/workflows`);

function ProjectGroup({ heading, projects }: { heading: string; projects: readonly Project[] }) {
  const navigate = useNavigate();
  if (projects.length === 0) return null;
  return (
    <CommandGroup heading={heading}>
      {projects.map((project) => (
        <CommandItem
          key={project.id}
          value={`${project.name} ${project.path}`}
          data-testid={`workflows-project-${project.id}`}
          onSelect={() => {
            log.info('workflows.project_picked', { projectId: project.id });
            navigate(workflowsPath(project.id));
          }}
        >
          <FolderOpen
            className="icon-base shrink-0 text-[color:var(--project-icon-color)]"
            style={{ '--project-icon-color': project.color || colorFromName(project.name) }}
          />
          <span className="truncate">{project.name}</span>
        </CommandItem>
      ))}
    </CommandGroup>
  );
}

/**
 * `/workflows`: workflows belong to a project, so without exactly one picked
 * the view asks which one, the picked ones first. Choosing opens that
 * project's workflows and leaves the project filter as it is.
 */
export function WorkflowsProjectPicker() {
  const { t } = useTranslation();
  const projects = useProjects();
  const { projectId, projectIds } = useProjectScope();
  if (projectId) return <Navigate to={workflowsPath(projectId)} replace />;

  const picked = projects.filter((project) => projectIds.includes(project.id));
  const others = projects.filter((project) => !projectIds.includes(project.id));
  return (
    <div className="flex h-full items-start justify-center overflow-auto p-6 pt-24">
      <div className="w-full max-w-md space-y-3" data-testid="workflows-project-picker">
        <h1 className="text-base font-semibold">
          {t('workflows.pickProject', "Which project's workflows?")}
        </h1>
        <Command outlined filter={matches} className="h-auto">
          <CommandInput
            data-testid="workflows-project-search"
            placeholder={t('sidebar.searchProjects', 'Search projects…')}
          />
          <CommandList>
            <CommandEmpty>{t('commandPalette.noResults')}</CommandEmpty>
            <ProjectGroup
              heading={t('workflows.pickedProjects', 'In the project filter')}
              projects={picked}
            />
            <ProjectGroup
              heading={
                picked.length > 0
                  ? t('workflows.otherProjects', 'Other projects')
                  : t('workflows.projects', 'Projects')
              }
              projects={others}
            />
          </CommandList>
        </Command>
      </div>
    </div>
  );
}
