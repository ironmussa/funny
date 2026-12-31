import type { InboxItem } from '@funny/shared';
import { LifeBuoy } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  EventCard,
  EventCardActions,
  EventCardBar,
  EventCardBody,
  EventCardIcon,
} from '@/components/thread/EventCard';
import { Button } from '@/components/ui/button';
import { retryRunIssues, triageRun } from '@/data/automations/actions';
import { useThreadAutomationItem } from '@/data/automations/hooks';
import { useSolveRunInNewThread } from '@/hooks/use-continue-in-new-thread';
import { useUIStore } from '@/stores/ui-store';

import { type RunSolution, runSolution } from './run-solution';
import { useOpenRun, useRunAgain } from './use-run-recovery';

const LABEL = {
  solved: 'automationRecovery.seeRun',
  'retry-issues': 'automationRecovery.retryIssues',
  continue: 'thread.acceptContinue',
  edit: 'automationRecovery.edit',
  'run-again': 'automationRecovery.runAgain',
} as const satisfies Record<RunSolution, string>;

/** Why it failed and what the first button does, in one or two sentences. */
function useHint({ run }: Pick<InboxItem, 'run'>, solution: RunSolution): string {
  const { t, i18n } = useTranslation();
  if (run.solvedBy) {
    const date = new Date(run.solvedBy.completedAt).toLocaleString(i18n.language, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    return t('automationRecovery.hint.solved', { date });
  }
  // Its findings have an issue or are a later run's: only running again is left.
  if (run.failure === 'issues' && solution !== 'retry-issues') {
    return t('automationRecovery.hint.issuesAgain');
  }
  return t(`automationRecovery.hint.${run.failure ?? 'unknown'}`);
}

/**
 * How to solve a failed run: the first thing to try, by why it failed, and
 * what always can be done. The same in its thread and on its own page.
 */
export function RunRecoveryCard({
  item: { run, automation },
  onContinue,
}: {
  item: Pick<InboxItem, 'run' | 'automation'>;
  /** Goes on with the run's thread, when it was cut and is the one shown. */
  onContinue?: () => void;
}) {
  const { t } = useTranslation();
  const openRun = useOpenRun();
  const { starting, again } = useRunAgain();
  const [opening, setOpening] = useState(false);
  const solveInNewThread = useSolveRunInNewThread({ run, automation });
  const solution = runSolution(run, onContinue !== undefined);
  const hint = useHint({ run }, solution);

  const runItAgain = () => void again(run.id, automation);
  const retryIssues = async () => {
    setOpening(true);
    await retryRunIssues(run.id);
    setOpening(false);
  };
  const act = {
    solved: () => run.solvedBy && openRun(run.solvedBy, automation.projectId),
    'retry-issues': () => void retryIssues(),
    continue: () => onContinue?.(),
    edit: () =>
      useUIStore
        .getState()
        .openAutomationSettings(automation.projectId, { id: automation.id, review: false }),
    'run-again': runItAgain,
  } satisfies Record<RunSolution, () => void>;
  const busy = starting || opening;

  return (
    <EventCard padding="none" data-testid={`run-recovery-${run.id}`}>
      <EventCardBar>
        <EventCardIcon icon={LifeBuoy} />
        <span className="text-foreground font-medium">{t('automationRecovery.title')}</span>
      </EventCardBar>
      <EventCardBody className="space-y-3">
        <p className="text-muted-foreground">{hint}</p>
        <EventCardActions>
          {solveInNewThread && solution !== 'solved' && (
            <Button
              size="xs"
              variant="ghost"
              onClick={solveInNewThread}
              data-testid="run-recovery-agent"
            >
              {t('automationRecovery.withAgent')}
            </Button>
          )}
          {run.triageStatus === 'pending' && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void triageRun(run.id, 'reviewed')}
              data-testid="run-recovery-review"
            >
              {t('automationInbox.markReviewed')}
            </Button>
          )}
          {solution !== 'run-again' && solution !== 'solved' && (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={runItAgain}
              data-testid="run-recovery-again"
            >
              {t('automationRecovery.runAgain')}
            </Button>
          )}
          <Button
            size="xs"
            disabled={busy}
            onClick={act[solution]}
            data-testid={`run-recovery-${solution}`}
          >
            {t(LABEL[solution])}
          </Button>
        </EventCardActions>
      </EventCardBody>
    </EventCard>
  );
}

/**
 * The failed run of a thread that still waits for its owner. One they reviewed
 * or dismissed is settled: its thread shows nothing more.
 */
function useUnsolvedRun(threadId: string | undefined) {
  const item = useThreadAutomationItem(threadId);
  return item?.run.status === 'failed' && item.run.triageStatus === 'pending' ? item : undefined;
}

/** Whether the card of a thread that was cut is the one that offers to go on with it. */
export function useRecoveryContinues(threadId: string | undefined): boolean {
  const item = useUnsolvedRun(threadId);
  return item !== undefined && runSolution(item.run, true) === 'continue';
}

/** The card at the end of a failed run's thread. */
export function ThreadRunRecovery({
  threadId,
  onContinue,
}: {
  threadId: string | undefined;
  onContinue?: () => void;
}) {
  const item = useUnsolvedRun(threadId);
  if (!item) return null;
  return <RunRecoveryCard item={item} onContinue={onContinue} />;
}
