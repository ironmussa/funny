import type { AgentProvider } from '@funny/shared';
import {
  AGENT_THREAD_MODEL_NOTE_MAX,
  AGENT_THREAD_MODELS_MAX,
  agentThreadModelKey,
  offeredThreadModels,
  type AgentThreadModel,
} from '@funny/shared/contracts/agent-thread-models';
import { getDefaultModel } from '@funny/shared/models';
import { Plus, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ModelCombobox } from '@/components/general-settings-project/ModelCombobox';
import { useProviderModelOptions } from '@/components/general-settings-project/use-provider-model-options';
import { SettingsSection } from '@/components/settings/SettingRow';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { updateProfile } from '@/data/profile/actions';
import { useProfile } from '@/data/profile/hooks';
import { getEffortLevels, PROVIDER_MODELS, PROVIDERS } from '@/lib/providers';

type Effort = AgentThreadModel['effort'];

/** The select's value for "the model's default thinking level". */
const DEFAULT_EFFORT = 'default';

/** `effort` when the model has that level, else undefined. */
function effortOf(provider: string, model: string, effort: string | undefined): Effort {
  // SAFETY: EFFORT_LEVELS holds only EffortLevel values.
  return getEffortLevels(model, provider).find(({ value }) => value === effort)?.value as Effort;
}

/**
 * A choice of `provider` that `taken` does not list yet, for the user to change:
 * its default model, then that model at each thinking level, then the others.
 */
function freeChoice(
  provider: AgentProvider,
  taken: readonly AgentThreadModel[],
): Omit<AgentThreadModel, 'note'> | undefined {
  const keys = new Set(taken.map(agentThreadModelKey));
  const known = (PROVIDER_MODELS[provider] ?? []).map(({ value }) => value);
  return [...new Set<string>([getDefaultModel(provider), ...known])]
    .flatMap((model) => [
      { provider, model },
      ...getEffortLevels(model, provider).map(({ value }) => ({
        provider,
        model,
        effort: effortOf(provider, model, value),
      })),
    ])
    .find((choice) => !keys.has(agentThreadModelKey(choice)));
}

function EntryRow({
  entry,
  onChange,
  onProvider,
  onRemove,
}: {
  entry: AgentThreadModel;
  onChange: (entry: AgentThreadModel) => void;
  onProvider: (provider: AgentProvider) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const [note, setNote] = useState(entry.note);
  const { provider, model } = entry;
  const listed = useProviderModelOptions(provider);
  // A model of a catalog the runner has not reported (yet) still shows its id.
  const options = listed.some(({ value }) => value === model)
    ? listed
    : [...listed, { value: model, label: model }];
  const efforts = getEffortLevels(model, provider);
  const name = options.find(({ value }) => value === model)?.label ?? model;
  const testId = `settings-agent-thread-model-${agentThreadModelKey(entry)}`;

  return (
    <div className="space-y-2 px-4 py-3" data-testid={testId}>
      <div className="flex flex-wrap items-center gap-2">
        <ModelCombobox
          value={provider}
          onChange={onProvider}
          options={PROVIDERS}
          placeholder={t('settings.selectProvider')}
          searchPlaceholder={t('settings.searchProvider')}
          testId={`${testId}-provider`}
        />
        <ModelCombobox
          value={model}
          onChange={(value) =>
            onChange({ ...entry, model: value, effort: effortOf(provider, value, entry.effort) })
          }
          options={options}
          placeholder={t('settings.selectModel')}
          searchPlaceholder={t('settings.searchModel')}
          testId={`${testId}-model`}
        />
        {efforts.length > 0 && (
          <Select
            value={entry.effort ?? DEFAULT_EFFORT}
            onValueChange={(value) =>
              onChange({ ...entry, effort: effortOf(provider, model, value) })
            }
          >
            <SelectTrigger
              className="w-[180px]"
              aria-label={t('settings.agentThreadModelEffortOf', { model: name })}
              data-testid={`${testId}-effort`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={DEFAULT_EFFORT} data-testid={`${testId}-effort-default`}>
                {t('settings.agentThreadModelEffortDefault')}
              </SelectItem>
              {efforts.map(({ value, label }) => (
                <SelectItem key={value} value={value} data-testid={`${testId}-effort-${value}`}>
                  {t(`settings.effort.${value}`, label)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto"
          onClick={onRemove}
          aria-label={t('settings.agentThreadModelRemove', { model: name })}
          data-testid={`${testId}-remove`}
        >
          <Trash2 className="icon-sm" />
        </Button>
      </div>
      <Input
        value={note}
        maxLength={AGENT_THREAD_MODEL_NOTE_MAX}
        placeholder={t('settings.agentThreadModelNote')}
        aria-label={t('settings.agentThreadModelNoteOf', { model: name })}
        onChange={(event) => setNote(event.target.value)}
        onBlur={() => {
          if (note.trim() !== entry.note) onChange({ ...entry, note: note.trim() });
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
        data-testid={`${testId}-note`}
      />
    </div>
  );
}

/**
 * Preferences › Models: the list the user's agents may choose from when they
 * start a thread (`agentThreadModels`): provider, model, thinking level and a
 * note on when to use it. An agent sees the list from its next start.
 */
export function AgentThreadModelsSetting() {
  const { t } = useTranslation();
  const profile = useProfile();
  // The list as the user left it, ahead of the saves that are on their way.
  const [edited, setEdited] = useState<AgentThreadModel[] | null>(null);
  const saving = useRef(Promise.resolve());
  if (!profile) return null;
  const entries: AgentThreadModel[] =
    edited ??
    offeredThreadModels(profile.agentThreadModels).map(({ provider, model, effort, note }) => ({
      provider,
      model,
      effort,
      note,
    }));

  const save = (next: AgentThreadModel[]) => {
    if (new Set(next.map(agentThreadModelKey)).size < next.length) {
      toast.error(t('settings.agentThreadModelTwice'));
      return;
    }
    setEdited(next);
    // One at a time: each save sends the whole list, so the last one must arrive last.
    saving.current = saving.current.then(async () => {
      const result = await updateProfile({ agentThreadModels: next });
      if (result.isOk()) {
        toast.success(t('settings.saved'), { id: 'settings-saved' });
        return;
      }
      setEdited(null);
      toast.error(t('profile.saveFailed'));
    });
  };
  const replace = (index: number, entry: AgentThreadModel) => save(entries.with(index, entry));

  const changeProvider = (index: number, provider: AgentProvider) => {
    const entry = entries[index];
    if (!entry || entry.provider === provider) return;
    const choice = freeChoice(provider, entries);
    if (choice) replace(index, { ...choice, note: entry.note });
    else toast.error(t('settings.agentThreadModelTwice'));
  };

  const add = () => {
    const choice = freeChoice('claude', entries);
    if (choice) save([...entries, { ...choice, note: '' }]);
  };

  return (
    <>
      <SettingsSection settingId="models.agent-thread-models" className="mt-6">
        {t('settings.agentThreadModels')}
      </SettingsSection>
      <p className="text-muted-foreground px-1 pb-3 text-sm">
        {t('settings.agentThreadModelsDesc')}
      </p>
      <div className="settings-card">
        {entries.map((entry, index) => (
          <EntryRow
            key={agentThreadModelKey(entry)}
            entry={entry}
            onChange={(next) => replace(index, next)}
            onProvider={(provider) => changeProvider(index, provider)}
            onRemove={() => save(entries.toSpliced(index, 1))}
          />
        ))}
        {entries.length === 0 && (
          <p
            className="text-muted-foreground px-4 py-3 text-sm"
            data-testid="settings-agent-thread-models-empty"
          >
            {t('settings.agentThreadModelsEmpty')}
          </p>
        )}
        <div className="px-4 py-3">
          <Button
            variant="outline"
            size="sm"
            onClick={add}
            disabled={entries.length >= AGENT_THREAD_MODELS_MAX}
            data-testid="settings-agent-thread-models-add"
          >
            <Plus className="icon-sm" />
            {t('settings.agentThreadModelAdd')}
          </Button>
        </div>
      </div>
    </>
  );
}
