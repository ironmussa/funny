import type { ToolPolicyId } from '@funny/shared/tool-policy';
import { useTranslation } from 'react-i18next';

import { LabelBadge } from '@/components/ui/label-badge';
import { WithTooltip } from '@/components/ui/tooltip';
import { TOOL_POLICY_LABELS } from '@/lib/tool-policy';

/**
 * The name of a thread's tool policy when it is not the Default one (openspec
 * `agent-tool-policy`): an orchestrator's header says so, since that thread
 * edits nothing and runs nothing itself.
 */
export function ThreadToolPolicyBadge({ policy }: { policy: ToolPolicyId | undefined }) {
  const { t } = useTranslation();
  if (!policy || policy === 'default') return null;
  return (
    <WithTooltip label={t(`${TOOL_POLICY_LABELS[policy]}Desc`)}>
      <LabelBadge tone="info" data-testid="thread-tool-policy">
        {t(TOOL_POLICY_LABELS[policy])}
      </LabelBadge>
    </WithTooltip>
  );
}
