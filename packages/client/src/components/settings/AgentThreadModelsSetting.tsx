import {
  AGENT_THREAD_MODEL_NOTE_MAX,
  offeredThreadModels,
  type AgentThreadModel,
} from '@funny/shared/contracts/agent-thread-models';
import { getProviderModelsWithLabels } from '@funny/shared/models';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { SettingsSection } from '@/components/settings/SettingRow';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { updateProfile } from '@/data/profile/actions';
import { useProfile } from '@/data/profile/hooks';

/** Claude's models, the last added to the catalog first. */
const MODELS = getProviderModelsWithLabels('claude').reverse();

function ModelRow({
  model,
  label,
  note,
  onChange,
}: {
  model: string;
  label: string;
  /** Its saved note, or null while agents may not use the model. */
  note: string | null;
  onChange: (note: string | null) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(note ?? '');
  const id = `agent-thread-model-${model}`;

  return (
    <div className="flex min-h-8 items-center gap-3">
      <Checkbox
        id={id}
        checked={note !== null}
        onCheckedChange={(checked) => onChange(checked ? draft.trim() : null)}
        data-testid={`settings-${id}`}
      />
      <label htmlFor={id} className="w-28 shrink-0 text-sm">
        {label}
      </label>
      {note !== null && (
        <Input
          value={draft}
          maxLength={AGENT_THREAD_MODEL_NOTE_MAX}
          placeholder={t('settings.agentThreadModelNote')}
          aria-label={t('settings.agentThreadModelNoteOf', { model: label })}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            if (draft.trim() !== note) onChange(draft.trim());
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
          className="min-w-0 flex-1"
          data-testid={`settings-${id}-note`}
        />
      )}
    </div>
  );
}

/**
 * Preferences › Models: the models the user's agents may choose when they start
 * a thread, each with a note on when to use it (`agentThreadModels`). An agent
 * sees the list from its next start.
 */
export function AgentThreadModelsSetting() {
  const { t } = useTranslation();
  const profile = useProfile();
  if (!profile) return null;
  const chosen = offeredThreadModels(profile.agentThreadModels);

  const change = async (model: string, note: string | null) => {
    const next: AgentThreadModel[] = MODELS.flatMap(({ value }) => {
      const kept = value === model ? note : chosen.find((entry) => entry.model === value)?.note;
      return kept === null || kept === undefined ? [] : [{ model: value, note: kept }];
    });
    const result = await updateProfile({ agentThreadModels: next });
    if (result.isOk()) toast.success(t('settings.saved'), { id: 'settings-saved' });
    else toast.error(t('profile.saveFailed'));
  };

  return (
    <>
      <SettingsSection settingId="models.agent-thread-models" className="mt-6">
        {t('settings.agentThreadModels')}
      </SettingsSection>
      <p className="text-muted-foreground px-1 pb-3 text-sm">
        {t('settings.agentThreadModelsDesc')}
      </p>
      <div className="settings-card space-y-1 px-4 py-3">
        {MODELS.map(({ value, label }) => (
          <ModelRow
            key={value}
            model={value}
            label={label}
            note={chosen.find((entry) => entry.model === value)?.note ?? null}
            onChange={(note) => void change(value, note)}
          />
        ))}
      </div>
    </>
  );
}
