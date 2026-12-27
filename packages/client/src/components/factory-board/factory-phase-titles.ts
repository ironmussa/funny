/** EXPERIMENT: the words of the phases board and the stepper list. */
import { useTranslation } from 'react-i18next';

import type { FactoryRunAttention, FactoryRunPhase, FactoryRunStage } from './run-phases';

export function useFactoryPhaseTitles() {
  const { t } = useTranslation();
  const phase: Record<FactoryRunPhase, string> = {
    queue: t('factoryPhases.phase.queue', 'Queue'),
    build: t('factoryPhases.phase.build', 'Build'),
    verify: t('factoryPhases.phase.verify', 'Verify'),
    land: t('factoryPhases.phase.land', 'Land'),
    done: t('factoryPhases.phase.done', 'Done'),
  };
  const phaseDetail: Record<FactoryRunPhase, string> = {
    queue: t('factoryPhases.phaseDetail.queue', 'Not started yet'),
    build: t('factoryPhases.phaseDetail.build', 'Triage and implementation'),
    verify: t('factoryPhases.phaseDetail.verify', 'Pull request, proof, CI and review'),
    land: t(
      'factoryPhases.phaseDetail.land',
      'Merge, or a pull request open toward its destination',
    ),
    done: t('factoryPhases.phaseDetail.done', 'Merged or ended'),
  };
  const stage: Record<FactoryRunStage, string> = {
    queue: t('factoryPhases.stage.queue', 'Queue'),
    triage: t('factoryPhases.stage.triage', 'Triage'),
    implementing: t('factoryPhases.stage.implementing', 'Implement'),
    pr: t('factoryPhases.stage.pr', 'PR'),
    ci: t('factoryPhases.stage.ci', 'CI'),
    review: t('factoryPhases.stage.review', 'Review'),
    merge: t('factoryPhases.stage.merge', 'Merge'),
    delivery: t('factoryPhases.stage.delivery', 'Delivery'),
    done: t('factoryPhases.stage.done', 'Done'),
  };
  const attention: Record<FactoryRunAttention, string> = {
    needs_you: t('factoryPhases.attention.needsYou', 'Needs you'),
    moving: t('factoryPhases.attention.moving', 'Moving'),
    waiting: t('factoryPhases.attention.waiting', 'Waiting'),
  };
  const attentionDetail: Record<FactoryRunAttention, string> = {
    needs_you: t('factoryPhases.attentionDetail.needsYou', 'A person has to act'),
    moving: t('factoryPhases.attentionDetail.moving', 'The factory is working on it'),
    waiting: t(
      'factoryPhases.attentionDetail.waiting',
      'On hold, or waiting for the run it is stacked on to merge: it asks nothing of you',
    ),
  };
  const stopped = t('factoryPhases.stopped', 'Stopped');
  const stoppedDetail = t(
    'factoryPhases.stoppedDetail',
    'Runs that need a person or wait; the card says where each one stopped',
  );
  return { phase, phaseDetail, stage, attention, attentionDetail, stopped, stoppedDetail };
}
