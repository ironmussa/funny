/**
 * The chips a run's gates and wait give its board card (openspec
 * factory-pipeline-board): why it waits or what stopped it, then the gates.
 */
import { useTranslation } from 'react-i18next';

import { pullRequestNumber } from '@/components/thread/FactoryRunControls';
import type { LabelBadgeTone } from '@/components/ui/label-badge';
import { usePRDetail, usePRPolling } from '@/data/pull-requests/hooks';
import type { FactoryRun } from '@/lib/api/factory';

import { FactoryBoardChip } from './FactoryBoardChip';
import { liveCiChip } from './run-ci-live';
import { type FactoryGateChip, factoryRunGateChips, type FactoryGateTone } from './run-gates';

const TONE: Record<FactoryGateTone, LabelBadgeTone> = {
  pass: 'success',
  fail: 'danger',
  warn: 'warning',
  neutral: 'neutral',
};

/**
 * The CI chip of a run waiting for CI: its pull request's checks as they run
 * (polled while the card is shown), else the run's own "CI running".
 */
function LiveCiGateChip({
  run,
  chip,
  detail,
}: {
  run: FactoryRun & { projectId?: string };
  chip: FactoryGateChip;
  detail: string | undefined;
}) {
  const { t } = useTranslation();
  const prNumber = run.prUrl ? (pullRequestNumber(run.prUrl) ?? undefined) : undefined;
  usePRPolling(run.projectId, prNumber, true);
  const pr = usePRDetail(run.projectId, prNumber).detail;
  const live = pr ? liveCiChip(t, pr) : null;
  const testId = `factory-board-gate-${run.id}-${chip.id}`;
  if (!live) {
    return (
      <FactoryBoardChip
        label={chip.label}
        tone={TONE[chip.tone]}
        detail={detail}
        testId={testId}
        data={{ 'data-tone': chip.tone }}
      />
    );
  }
  return (
    <FactoryBoardChip
      label={live.label}
      tone={live.tone}
      detail={[live.detail, detail].filter(Boolean).join('\n\n')}
      testId={testId}
      data={{ 'data-tone': live.tone, 'data-live': 'true' }}
    />
  );
}

export function FactoryRunGateChips({ run }: { run: FactoryRun & { projectId?: string } }) {
  const { t } = useTranslation();
  const chips = factoryRunGateChips(t, run);
  if (chips.length === 0) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-1"
      data-testid={`factory-board-gates-${run.id}`}
    >
      {chips.map((chip) => {
        const staleNote = chip.stale ? t('factoryBoard.gate.stale', 'For an older commit') : '';
        const detail = [chip.detail, staleNote].filter(Boolean).join('\n');
        if (chip.id === 'ci') {
          return (
            <LiveCiGateChip key={chip.id} run={run} chip={chip} detail={detail || undefined} />
          );
        }
        return (
          <FactoryBoardChip
            key={chip.id}
            label={chip.label}
            tone={chip.stale ? 'neutral' : TONE[chip.tone]}
            detail={detail || undefined}
            faded={chip.stale}
            testId={`factory-board-gate-${run.id}-${chip.id}`}
            data={{ 'data-tone': chip.tone, 'data-stale': chip.stale ? 'true' : undefined }}
          />
        );
      })}
    </div>
  );
}
