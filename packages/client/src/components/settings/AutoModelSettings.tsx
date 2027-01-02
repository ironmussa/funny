import type { AgentProvider } from '@funny/shared';
import type {
  AutoModelLevel,
  AutoModelLevelChanges,
  ModelChoice,
} from '@funny/shared/contracts/auto-model';
import { getDefaultModel } from '@funny/shared/models';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { ModelCombobox } from '@/components/general-settings-project/ModelCombobox';
import { useProviderModelOptions } from '@/components/general-settings-project/use-provider-model-options';
import { SettingRow, SettingsSection } from '@/components/settings/SettingRow';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { useAutoModelAvailable } from '@/data/model-router/hooks';
import { updateProfile } from '@/data/profile/actions';
import { useProfile } from '@/data/profile/hooks';
import { PROVIDERS } from '@/lib/providers';

const PROVIDER_OPTIONS = PROVIDERS.map(({ value, label }) => ({ value, label }));

function LevelModel({
  level,
  choice,
  save,
}: {
  level: AutoModelLevel;
  choice: ModelChoice;
  save: (changes: AutoModelLevelChanges) => void;
}) {
  const { t } = useTranslation();
  const { provider, model } = choice;
  const listed = useProviderModelOptions(provider);
  // A saved model the provider no longer lists stays selectable.
  const models = listed.some((option) => option.value === model)
    ? listed
    : [{ value: model, label: model }, ...listed];

  return (
    <div className="flex items-center gap-2">
      <ModelCombobox
        value={provider}
        onChange={(next) => {
          // SAFETY: the options are PROVIDERS, whose values are AgentProvider ids.
          const nextModel = getDefaultModel(next as AgentProvider);
          if (next !== provider) save({ [level]: { provider: next, model: nextModel } });
        }}
        options={PROVIDER_OPTIONS}
        placeholder={t('settings.selectProvider')}
        searchPlaceholder={t('settings.searchProvider')}
        testId={`settings-auto-model-${level}-provider`}
      />
      <ModelCombobox
        value={model}
        onChange={(next) => save({ [level]: { provider, model: next } })}
        options={models}
        placeholder={t('settings.selectModel')}
        searchPlaceholder={t('settings.searchModel')}
        testId={`settings-auto-model-${level}-model`}
      />
    </div>
  );
}

/**
 * Preferences › Models: the model each level of the automatic one runs on
 * (`autoModelLevels`, openspec `auto-model-routing`). Shown where the server can
 * choose; it reads them at each turn, so a change applies to the next one.
 */
export function AutoModelSettings() {
  const { t } = useTranslation();
  const available = useAutoModelAvailable();
  const levels = useProfile()?.autoModelLevels;
  const lastSave = useRef<Promise<void>>(Promise.resolve());
  if (!available || !levels) return null;

  const send = async (autoModelLevels: AutoModelLevelChanges) => {
    const result = await updateProfile({ autoModelLevels });
    if (result.isOk()) toast.success(t('settings.saved'), { id: 'settings-saved' });
    else toast.error(t('profile.saveFailed'));
  };
  // One at a time: each answer is the whole profile, so an older one must not come last.
  const save = (changes: AutoModelLevelChanges) => {
    lastSave.current = lastSave.current.then(() => send(changes));
  };
  const control = (level: AutoModelLevel) => (
    <LevelModel level={level} choice={levels[level]} save={save} />
  );

  return (
    <>
      <SettingsSection settingId="models.auto-model" className="mt-6">
        {t('settings.autoModel')}
      </SettingsSection>
      <p className="text-muted-foreground px-1 pb-3 text-sm">{t('settings.autoModelDesc')}</p>
      <div className="settings-card">
        <SettingRow
          settingId="models.auto-model-light"
          title={t('settings.autoModelLight')}
          description={t('settings.autoModelLightDesc')}
        >
          {control('light')}
        </SettingRow>
        <SettingRow
          settingId="models.auto-model-mid"
          title={t('settings.autoModelMid')}
          description={t('settings.autoModelMidDesc')}
        >
          {control('mid')}
        </SettingRow>
        <SettingRow
          settingId="models.auto-model-frontier"
          title={t('settings.autoModelFrontier')}
          description={t('settings.autoModelFrontierDesc')}
        >
          {control('frontier')}
        </SettingRow>
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <p className="text-muted-foreground text-xs">{t('settings.autoModelHint')}</p>
          <Button
            variant="ghost"
            onClick={() => save({ light: null, mid: null, frontier: null })}
            data-testid="settings-auto-model-reset"
          >
            {t('settings.autoModelReset')}
          </Button>
        </div>
      </div>
    </>
  );
}
