import { UserRound } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { toast } from '@/components/ui/toast';
import { setProjectAgentProfile } from '@/data/agent-profiles/actions';
import { useAgentProfiles, useProjectAgentProfile } from '@/data/agent-profiles/hooks';
import { whilePending } from '@/lib/while-pending';

import type { PromptOptionChoice, PromptOptionSection } from './PromptOptionsMenu';

const RUNNER_DEFAULT = '__runner_default__';

/**
 * Picks the execution profile bound to the project, the one the next message
 * (new thread or follow-up) runs with: the same setting as Settings > Agent
 * profiles. Lists only the selected provider's profiles plus "Runner default"
 * (the runner's own login); null when that provider has no profile. A section of the
 * prompt's "+" menu (`PromptOptionsMenu`).
 *
 * @param provider Provider of the selected model: a profile only applies to its own provider.
 */
export function useAgentProfileSection(
  projectId: string | undefined,
  provider: string,
): PromptOptionSection | null {
  const { t } = useTranslation();
  const profiles = useAgentProfiles();
  const bound = useProjectAgentProfile(projectId);
  const [saving, setSaving] = useState(false);

  const options = profiles?.filter((profile) => profile.provider === provider) ?? [];
  if (!projectId || options.length === 0) return null;

  // A binding to another provider's profile does not apply to this model.
  const value = bound && bound.provider === provider ? bound.id : RUNNER_DEFAULT;

  const change = async (next: string) => {
    if (next === value) return;
    await whilePending(setSaving, async () => {
      const result = await setProjectAgentProfile(projectId, next === RUNNER_DEFAULT ? null : next);
      if (result.isErr()) {
        toast.error(t('agentProfiles.bindingSaveError', 'Failed to save project profile'), {
          description: result.error.message,
        });
      }
    });
  };

  const choices: PromptOptionChoice[] = [
    {
      value: RUNNER_DEFAULT,
      label: t('prompt.agentProfileRunnerDefault'),
      testId: 'prompt-agent-profile-default',
    },
    ...options.map((profile) => ({
      value: profile.id,
      label: profile.name,
      testId: `prompt-agent-profile-option-${profile.id}`,
    })),
  ];
  return {
    id: 'profile',
    testId: 'prompt-agent-profile',
    title: t('prompt.mobileSelectors.profile', 'Profile'),
    icon: UserRound,
    value,
    options: choices,
    disabled: saving,
    onChange: (next) => void change(next),
  };
}
