import { TOOL_POLICY_IDS, type ToolPolicyId } from '@funny/shared/tool-policy';
import { useTranslation } from 'react-i18next';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  effectiveToolPolicy,
  orchestratorUnavailableReason,
  TOOL_POLICY_LABELS,
  type ToolPolicyContext,
} from '@/lib/tool-policy';

function isToolPolicyId(value: string): value is ToolPolicyId {
  return TOOL_POLICY_IDS.some((id) => id === value);
}

/**
 * The tool policy of a new thread (openspec `agent-tool-policy`): Default, or
 * Orchestrator where funny can hold the agent to it. A policy that is not
 * available shows why and cannot be picked; a pick that stops being available
 * (the provider changed) reads as Default, which is what the thread gets.
 */
export function ToolPolicySelect({
  value,
  onChange,
  context,
}: {
  value: ToolPolicyId;
  onChange: (policy: ToolPolicyId) => void;
  context: ToolPolicyContext;
}) {
  const { t } = useTranslation();
  const unavailable = orchestratorUnavailableReason(context);
  return (
    <Select
      value={effectiveToolPolicy(value, context)}
      onValueChange={(next) => {
        if (isToolPolicyId(next)) onChange(next);
      }}
    >
      <SelectTrigger
        data-testid="new-thread-tool-policy"
        aria-label={t('toolPolicy.label')}
        tabIndex={-1}
        size="xs"
        variant="ghost"
        className="w-auto shrink-0 whitespace-nowrap"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent side="top" align="start">
        <SelectItem value="default" size="sm" data-testid="new-thread-tool-policy-default">
          {t(TOOL_POLICY_LABELS.default)}
        </SelectItem>
        <SelectItem
          value="orchestrator"
          size="sm"
          disabled={unavailable !== null}
          data-testid="new-thread-tool-policy-orchestrator"
        >
          {unavailable
            ? `${t(TOOL_POLICY_LABELS.orchestrator)} · ${t(unavailable)}`
            : t(TOOL_POLICY_LABELS.orchestrator)}
        </SelectItem>
      </SelectContent>
    </Select>
  );
}
