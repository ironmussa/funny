/**
 * A project's "Automatic worktree cleanup" (openspec `storage-cleanup`):
 * Inherit (the user's Settings → Worktrees → Cleanup), Off, or Custom rules.
 * Custom rules run even while a member's own automatic cleanup is off. Changing
 * it needs `manage` on the project.
 */
import { DEFAULT_WORKTREE_CLEANUP_POLICY } from '@funny/shared/contracts/storage-cleanup';
import { useTranslation } from 'react-i18next';

import { ProjectCleanupRules } from '@/components/settings/WorktreeCleanupSettings';
import { toast } from '@/components/ui/toast';
import { useCanManageProject } from '@/data/projects/hooks';
import { saveProjectCleanup } from '@/data/storage-cleanup/actions';
import { useProjectCleanup } from '@/data/storage-cleanup/hooks';
import type { ProjectWorktreeCleanup, WorktreeCleanupRules } from '@/lib/api/storage-cleanup';

import { ProjectSettingRow, SegmentedControl } from './setting-primitives';

type Mode = ProjectWorktreeCleanup['mode'];

const DEFAULT_RULES: WorktreeCleanupRules = {
  inactiveDays: DEFAULT_WORKTREE_CLEANUP_POLICY.inactiveDays,
  settledDays: DEFAULT_WORKTREE_CLEANUP_POLICY.settledDays,
  mergedPrs: DEFAULT_WORKTREE_CLEANUP_POLICY.mergedPrs,
  settledWithoutCommits: DEFAULT_WORKTREE_CLEANUP_POLICY.settledWithoutCommits,
  keepLocalChanges: DEFAULT_WORKTREE_CLEANUP_POLICY.keepLocalChanges,
};

export function ProjectWorktreeCleanupSetting({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const cleanup = useProjectCleanup(projectId);
  const canManage = useCanManageProject(projectId);
  if (!cleanup) return null;

  const save = async (next: ProjectWorktreeCleanup) => {
    const result = await saveProjectCleanup(projectId, next);
    if (result.isOk()) toast.success(t('settings.saved'), { id: 'settings-saved' });
    else toast.error(t('cleanup.saveFailed'));
  };

  const onMode = (mode: Mode) => {
    if (mode === cleanup.mode) return;
    void save(mode === 'custom' ? { mode, rules: DEFAULT_RULES } : { mode });
  };

  return (
    <>
      <ProjectSettingRow
        settingId="project-general.worktree-cleanup"
        title={t('cleanup.project')}
        description={t('cleanup.projectDesc')}
      >
        <SegmentedControl<Mode>
          value={cleanup.mode}
          onChange={onMode}
          options={(['inherit', 'off', 'custom'] as const).map((mode) => ({
            value: mode,
            label: t(`cleanup.projectMode.${mode}`),
            testId: `project-cleanup-mode-${mode}`,
            disabled: !canManage,
          }))}
        />
      </ProjectSettingRow>
      {cleanup.mode === 'custom' && (
        <div className="border-border/50 border-b px-4 pb-3" data-testid="project-cleanup-rules">
          <ProjectCleanupRules
            rules={cleanup.rules}
            onChange={(update) => {
              if (canManage) void save({ mode: 'custom', rules: { ...cleanup.rules, ...update } });
            }}
          />
        </div>
      )}
    </>
  );
}
