import { DYNAMIC_MODEL_PROVIDER_IDS } from '@funny/shared/provider-descriptors';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useAcpModels } from '@/data/runner/hooks';
import type { ProviderModels } from '@/data/runner/queries';
import type { ProviderModelsProblem } from '@/lib/providers';

export interface ModelGroup {
  provider: string;
  providerLabel: string;
  models: { value: string; label: string; disabled?: boolean }[];
  /** Availability tagging (model-picker-availability) — set by useRunnerProviderGroups. */
  disabled?: boolean;
  disabledReason?: 'not-installed' | 'no-runner' | 'sandbox-unsupported';
  /** Set when an installed provider did not give its models. */
  modelsProblem?: ProviderModelsProblem;
}

/** What the picker says of a failed listing; nothing for a provider that is not installed. */
function modelsProblemOf(st: ProviderModels | undefined): ProviderModelsProblem | undefined {
  if (st?.status !== 'error' || st.reason === 'spawn_failed') return undefined;
  return st.reason === 'auth_required' ? 'signed-out' : 'not-loaded';
}

const DYNAMIC_PROVIDERS = new Set<string>(DYNAMIC_MODEL_PROVIDER_IDS);

/**
 * Merges every dynamic-catalog provider's runtime-discovered models into
 * the static unified model groups. Replaces the three near-identical
 * `use-{pi,cursor,opencode}-prompt-models` hooks: the provider list comes from
 * the manifest registry and the per-provider labels/i18n keys are derived
 * (`thread.model.${provider}${Suffix}`), so adding a dynamic provider needs no
 * new hook. A failed discovery is logged where it is fetched
 * (`data/runner/queries.ts`), once per request and not once per prompt input,
 * and the group says so (`modelsProblem`) beside the picker's own "Configure
 * provider…" entry instead of a synthetic error model option.
 */
export function useAcpPromptModels(baseUnifiedModelGroups: ModelGroup[]): ModelGroup[] {
  const { t } = useTranslation();
  // Discovers each dynamic provider on mount (shared and cached per provider).
  const byProvider = useAcpModels();

  return useMemo(() => {
    const tr = (key: string, fallback: string) => {
      const full = `thread.model.${key}`;
      const translated = t(full);
      return translated === full ? fallback : translated;
    };

    return baseUnifiedModelGroups.map((group) => {
      if (!DYNAMIC_PROVIDERS.has(group.provider)) return group;
      const provider = group.provider;
      const st = byProvider[provider];

      const defaultLabel = tr(`${provider}Default`, `${group.providerLabel} (configured default)`);
      const items: { value: string; label: string; disabled?: boolean }[] = [
        { value: `${provider}:default`, label: defaultLabel },
      ];

      if (st?.status === 'ready' && st.models.length > 0) {
        for (const m of st.models) {
          items.push({ value: `${provider}:${m.modelId}`, label: m.name || m.modelId });
        }
      } else if (st?.status === 'loading') {
        items.push({
          value: `${provider}:__loading__`,
          label: tr(`${provider}Loading`, 'Loading models…'),
          disabled: true,
        });
      }

      const modelsProblem = modelsProblemOf(st);
      return { ...group, models: items, ...(modelsProblem && { modelsProblem }) };
    });
  }, [baseUnifiedModelGroups, byProvider, t]);
}
