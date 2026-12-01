import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { SettingAnchor } from '@/components/settings/SettingRow';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { renameProject } from '@/data/projects/actions';
import { whilePending } from '@/lib/while-pending';

interface Props {
  projectId: string;
  currentName: string;
}

/** The project's display name. Renaming never touches the folder or the repository. */
export function ProjectNameSetting({ projectId, currentName }: Props) {
  const { t } = useTranslation();
  const [value, setValue] = useState(currentName);
  const [lastSeenName, setLastSeenName] = useState(currentName);
  const [saving, setSaving] = useState(false);

  // Follow the stored name when it changes elsewhere (or after a save).
  if (currentName !== lastSeenName) {
    setLastSeenName(currentName);
    setValue(currentName);
  }

  const trimmed = value.trim();
  const dirty = trimmed.length > 0 && trimmed !== currentName;

  const handleSave = async () => {
    if (!dirty) return;
    await whilePending(setSaving, async () => {
      const result = await renameProject(projectId, trimmed);
      if (result.isErr()) {
        toast.error(result.error.message, { id: 'project-settings-saved' });
        return;
      }
      toast.success(t('toast.projectRenamed', { name: trimmed }), {
        id: 'project-settings-saved',
      });
    });
  };

  return (
    <SettingAnchor
      settingId="project-general.name"
      className="border-border/50 flex flex-col gap-2 border-b px-4 py-3.5 last:border-b-0"
    >
      <div className="min-w-0">
        <p className="text-foreground text-sm font-medium">{t('settings.projectNameLabel')}</p>
        <p className="text-muted-foreground mt-0.5 text-xs">{t('settings.projectNameDesc')}</p>
      </div>
      <div className="flex gap-2">
        <Input
          data-testid="settings-project-name"
          className="flex-1"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') void handleSave();
            if (e.key === 'Escape') setValue(currentName);
          }}
        />
        <Button
          data-testid="settings-project-name-save"
          size="sm"
          disabled={!dirty || saving}
          onClick={handleSave}
        >
          {saving ? t('common.loading', 'Saving…') : t('common.save', 'Save')}
        </Button>
      </div>
    </SettingAnchor>
  );
}
