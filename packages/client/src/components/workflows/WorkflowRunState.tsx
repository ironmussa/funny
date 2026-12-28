import type { WorkflowRunSummary } from '@funny/shared/contracts/workflow-runs';
import { useTranslation } from 'react-i18next';

import { LabelBadge, type LabelBadgeTone } from '@/components/ui/label-badge';

type ShownState = WorkflowRunSummary['status'] | 'asks' | 'runner';

const TONE: Record<ShownState, LabelBadgeTone> = {
  running: 'info',
  completed: 'success',
  failed: 'danger',
  cancelled: 'neutral',
  asks: 'warning',
  runner: 'warning',
};

function shownState(run: WorkflowRunSummary): ShownState {
  if (run.status !== 'running') return run.status;
  if (run.approvals.length > 0) return 'asks';
  return run.waitReason ?? 'running';
}

/** A run's state, or what a working one waits for. */
export function WorkflowRunState({ run }: { run: WorkflowRunSummary }) {
  const { t } = useTranslation();
  const state = shownState(run);
  return (
    <LabelBadge tone={TONE[state]} data-testid={`workflow-run-state-${run.id}`} data-state={state}>
      {t(`workflows.state.${state}`)}
    </LabelBadge>
  );
}
