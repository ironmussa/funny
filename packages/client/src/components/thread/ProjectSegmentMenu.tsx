import { ExternalLink, FolderOpenDot } from 'lucide-react';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useProjectGitHubRepoUrl } from '@/data/projects/hooks';
import { api } from '@/lib/api';
import { toastError } from '@/lib/toast-error';

/**
 * The menu of a powerline's project segment: open the project's folder on the
 * host, open its repository on GitHub (only when its origin is on GitHub).
 */
export function ProjectSegmentMenu({
  trigger,
  projectId,
  projectPath,
}: {
  trigger: ReactElement;
  projectId: string;
  projectPath: string | undefined;
}) {
  const { t } = useTranslation();
  const githubUrl = useProjectGitHubRepoUrl(projectId);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" data-testid="powerline-project-menu">
        {projectPath && (
          <DropdownMenuItem
            data-testid="powerline-project-open-folder"
            onClick={async () => {
              const result = await api.openDirectory({ path: projectPath });
              if (result.isErr()) toastError(result.error);
            }}
          >
            <FolderOpenDot className="icon-sm" />
            {t('powerline.openFolder')}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          data-testid="powerline-project-open-github"
          disabled={!githubUrl}
          onClick={() => {
            if (githubUrl) window.open(githubUrl, '_blank', 'noopener,noreferrer');
          }}
        >
          <ExternalLink className="icon-sm" />
          {t('powerline.openOnGithub')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
