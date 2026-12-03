/**
 * The spec stage of the caller's issue factory (openspec factory-spec-stage):
 * where the implementer commits an approved spec. Whether a run may wait for a
 * spec is its flow's, not a setting: the flow's `spec` step (openspec
 * factory-spec-node).
 */
import { isRepositoryRelativePath } from '@funny/shared/contracts/factory';
import { useTranslation } from 'react-i18next';

import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import type { SaveFactorySettingsInput } from '@/lib/api/factory';

import { ProjectSettingRow } from './setting-primitives';

export function ProjectFactorySpecRows({
  commitSpecPath,
  rowKey,
  onSave,
}: {
  commitSpecPath: string;
  /** Changes after every save, so the input re-reads the confirmed value. */
  rowKey: string;
  onSave: (input: Pick<SaveFactorySettingsInput, 'commitSpecPath'>) => void;
}) {
  const { t } = useTranslation();
  const savePath = (value: string) => {
    const next = value.trim().replace(/\/+$/, '');
    if (next === commitSpecPath) return;
    if (next && !isRepositoryRelativePath(next)) {
      toast.error(
        t(
          'settings.projectFactoryCommitSpecInvalid',
          'Use a folder inside the repository, such as docs/specs, without ..',
        ),
      );
      return;
    }
    onSave({ commitSpecPath: next });
  };
  return (
    <ProjectSettingRow
      settingId="factory.commitSpecPath"
      title={t('settings.projectFactoryCommitSpec', 'Commit spec')}
      description={t(
        'settings.projectFactoryCommitSpecDesc',
        'A folder in the repository where the implementer commits the approved spec as issue-<number>.md. Empty: the spec is not committed. A run waits for a spec only when its flow has a spec step',
      )}
    >
      <Input
        key={`${rowKey}-${commitSpecPath}`}
        defaultValue={commitSpecPath}
        placeholder="docs/specs"
        className="w-[220px]"
        data-testid="settings-factory-commit-spec-path"
        onBlur={(e) => savePath(e.target.value)}
      />
    </ProjectSettingRow>
  );
}
