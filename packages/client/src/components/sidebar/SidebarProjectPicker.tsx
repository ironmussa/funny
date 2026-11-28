import { Folder, Layers } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useProjects } from '@/data/projects/hooks';
import { parseRoute } from '@/hooks/route-parser';
import { useProjectScope } from '@/hooks/use-project-scope';
import { scopedViewOf } from '@/lib/project-scope';
import { buildPath } from '@/lib/url';

const ALL_PROJECTS = '__all__';

/**
 * The sidebar's project dropdown: picks the project the sidebar shows and the
 * tool rail's kanban, factory and inbox open on, or every project.
 */
export function SidebarProjectPicker() {
  const { t } = useTranslation();
  const projects = useProjects();
  const { projectId, setProjectId } = useProjectScope();
  const known = projectId !== null && projects.some((p) => p.id === projectId);
  const { pathname } = useLocation();
  const navigate = useNavigate();

  // The project goes first in the URL. On a scoped view (`/kanban`) the pick
  // moves to that project's path (`/projects/<id>/kanban`), as a history entry
  // so back undoes it. On a project's own page (a thread), picking another
  // project opens that one, and "All projects" leaves the page alone.
  const pick = (value: string) => {
    const next = value === ALL_PROJECTS ? null : value;
    const route = parseRoute(pathname);
    setProjectId(next, { push: true });
    if (scopedViewOf(route)) return;
    if (next && route.projectId && next !== route.projectId) {
      navigate(buildPath(`/projects/${next}`));
    }
  };

  if (projects.length === 0) return null;

  return (
    <Select value={known ? projectId : ALL_PROJECTS} onValueChange={pick}>
      <SelectTrigger
        data-testid="sidebar-project-picker"
        size="sm"
        variant="ghost"
        className="w-full"
        aria-label={t('sidebar.projectPicker', 'Project')}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL_PROJECTS} size="sm" data-testid="sidebar-project-picker-all">
          <span className="flex items-center gap-2">
            <Layers className="icon-sm text-muted-foreground shrink-0" />
            <span>{t('sidebar.allProjects', 'All projects')}</span>
          </span>
        </SelectItem>
        {projects.map((p) => (
          <SelectItem
            key={p.id}
            value={p.id}
            size="sm"
            data-testid={`sidebar-project-picker-item-${p.id}`}
          >
            <span className="flex items-center gap-2">
              <Folder className="icon-sm shrink-0" />
              <span className="truncate">{p.name}</span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
