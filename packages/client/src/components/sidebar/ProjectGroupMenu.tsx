import type { Project } from '@funny/shared';
import { FolderOpenDot, MoreVertical, Plus, Settings, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useStartNewThread } from '@/components/app-toolbar/new-thread-action';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { WithTooltip } from '@/components/ui/tooltip';
import { useCanDeleteProject, useProjectById } from '@/data/projects/hooks';
import { api } from '@/lib/api';
import { toastError } from '@/lib/toast-error';
import { useUIStore } from '@/stores/ui-store';

interface ProjectGroupMenuProps {
  projectId: string;
  /** Ask to confirm the deletion of the project. */
  onDelete: (projectId: string, name: string) => void;
}

/**
 * The actions of a project's header in the thread list: a new thread on it, and
 * the ⋮ menu with its settings, its folder on the user's machine and its deletion. Hidden until the header (its
 * `group/project`) is hovered or holds the keyboard focus, like a thread row's.
 */
export function ProjectGroupMenu({ projectId, onDelete }: ProjectGroupMenuProps) {
  const { t } = useTranslation();
  const project = useProjectById(projectId);
  if (!project) return null;
  return (
    <span className="mr-1 flex shrink-0 opacity-0 group-focus-within/project:opacity-100 group-hover/project:opacity-100 has-[[data-popup-open]]:opacity-100">
      {/* A shared project with no folder of the user's yet can run no thread. */}
      {!project.needsSetup && <ProjectNewThreadButton projectId={projectId} />}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="muted"
            size="icon-xs"
            aria-label={t('sidebar.projectActions')}
            data-testid={`sidebar-project-menu-${projectId}`}
          >
            <MoreVertical className="icon-sm" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="bottom">
          <ProjectMenuItems project={project} onDelete={onDelete} />
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}

function ProjectNewThreadButton({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const start = useStartNewThread();
  const label = t('sidebar.newThread', 'New thread');
  return (
    <WithTooltip label={label}>
      <Button
        variant="muted"
        size="icon-xs"
        aria-label={label}
        data-testid={`sidebar-project-new-thread-${projectId}`}
        onClick={() => start(projectId)}
      >
        <Plus className="icon-sm" />
      </Button>
    </WithTooltip>
  );
}

/** Mounted while the menu is open, so a closed one asks for no role. */
function ProjectMenuItems({
  project,
  onDelete,
}: {
  project: Project;
  onDelete: ProjectGroupMenuProps['onDelete'];
}) {
  const { t } = useTranslation();
  const canDelete = useCanDeleteProject(project.id);
  // A shared project's `path` is its owner's; a member has their own folder, or none yet.
  const folder = project.needsSetup ? null : (project.localPath ?? project.path);
  return (
    <>
      <DropdownMenuItem
        data-testid={`sidebar-project-settings-${project.id}`}
        onClick={() => useUIStore.getState().openProjectSettings(project.id, 'general')}
      >
        <Settings className="icon-sm" />
        {t('sidebar.settings')}
      </DropdownMenuItem>
      {folder && (
        <DropdownMenuItem
          data-testid={`sidebar-project-open-directory-${project.id}`}
          onClick={async () => {
            const result = await api.openDirectory({ path: folder });
            if (result.isErr()) toastError(result.error);
          }}
        >
          <FolderOpenDot className="icon-sm" />
          {t('sidebar.openDirectory')}
        </DropdownMenuItem>
      )}
      {canDelete && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            data-testid={`sidebar-project-delete-${project.id}`}
            onClick={() => onDelete(project.id, project.name)}
          >
            <Trash2 className="icon-sm" />
            {t('sidebar.deleteProject')}
          </DropdownMenuItem>
        </>
      )}
    </>
  );
}
