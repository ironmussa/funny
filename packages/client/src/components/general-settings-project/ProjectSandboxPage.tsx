import { useProjectStore } from '@/stores/project-store';

import { ProjectSandboxSetting } from './ProjectSandboxSetting';
import { ProjectThreadModeSetting } from './ProjectThreadModeSetting';

/**
 * The project's sandbox settings on their own page. Desktop shows the same rows
 * in General, where the filter finds them; the mobile list has no filter, and
 * General is not offered to a collaborator, whose sandbox is their own.
 */
export function ProjectSandboxPage() {
  const projectId = useProjectStore((s) => s.selectedProjectId);
  if (!projectId) return null;
  return (
    <div className="settings-card">
      <ProjectThreadModeSetting projectId={projectId} />
      <ProjectSandboxSetting projectId={projectId} />
    </div>
  );
}
