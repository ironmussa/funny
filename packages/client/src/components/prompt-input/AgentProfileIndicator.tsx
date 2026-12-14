import { UserRound } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { WithTooltip } from '@/components/ui/tooltip';
import { setProjectAgentProfile } from '@/data/agent-profiles/actions';
import { useAgentProfiles, useProjectAgentProfile } from '@/data/agent-profiles/hooks';
import { whilePending } from '@/lib/while-pending';

const RUNNER_DEFAULT = '__runner_default__';

interface Props {
  projectId?: string;
  /** Provider of the selected model: a profile only applies to its own provider. */
  provider: string;
}

/**
 * Picks the execution profile bound to the project, the one the next message
 * (new thread or follow-up) runs with: the same setting as Settings > Agent
 * profiles. Lists only the selected provider's profiles plus "Runner default"
 * (the runner's own login); hidden when that provider has no profile.
 */
export function AgentProfileIndicator({ projectId, provider }: Props) {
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

  return (
    <Select value={value} onValueChange={change} disabled={saving}>
      <WithTooltip label={t('prompt.agentProfileHint')}>
        <SelectTrigger
          data-testid="prompt-agent-profile"
          tabIndex={-1}
          size="xs"
          variant="ghost"
          className="w-auto max-w-40 shrink-0 whitespace-nowrap"
          aria-label={t('prompt.agentProfileHint')}
        >
          {/* Icon and value are the trigger's own children: the trigger clamps a
              child span to one line (`[&>span]:line-clamp-1`), which would stack a
              wrapped icon above the name. */}
          <UserRound className="icon-xs shrink-0" />
          <SelectValue />
        </SelectTrigger>
      </WithTooltip>
      <SelectContent>
        <SelectItem value={RUNNER_DEFAULT} size="sm" data-testid="prompt-agent-profile-default">
          {t('prompt.agentProfileRunnerDefault')}
        </SelectItem>
        {options.map((profile) => (
          <SelectItem
            key={profile.id}
            value={profile.id}
            size="sm"
            data-testid={`prompt-agent-profile-option-${profile.id}`}
          >
            {profile.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
