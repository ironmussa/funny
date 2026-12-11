/**
 * Why a run is not moving, in one line, for its board card (openspec
 * factory-pipeline-board): the queue's wait reason, what triage asked, or the
 * reason the server recorded when the run parked or failed.
 */
import type { TFunction } from 'i18next';

import type { FactoryRun } from '@/lib/api/factory';
import {
  factoryRunReasonText,
  factoryWaitReasonText,
  isFactoryRunNotPushed,
  isFactoryRunUnsavedWork,
} from '@/lib/factory-run-labels';

type WaitingRun = Pick<FactoryRun, 'state' | 'waitReason' | 'triage' | 'reason'> &
  Partial<Pick<FactoryRun, 'spec'>>;

/** What a run waiting on its spec waits for: open questions, a draft to approve, or a problem. */
function needsSpecText(t: TFunction, run: WaitingRun): string {
  const spec = run.spec;
  if (spec?.problem) {
    return t('factoryBoard.waiting.specProblem', 'The spec writer gave no valid spec');
  }
  if (spec?.latest?.status === 'draft') {
    return t('factoryBoard.waiting.specDraft', 'A spec waits for approval');
  }
  if (spec?.latest?.status === 'questions') {
    return t('factoryBoard.waiting.specQuestions', 'The spec has {{count}} open questions', {
      count: spec.latest.questions.length,
    });
  }
  return t('factoryBoard.waiting.specWriting', 'A spec writer is reading the issue');
}

function needsInfoText(t: TFunction, run: WaitingRun): string {
  if (run.triage?.decision === 'already_done') {
    return t(
      'factoryBoard.waiting.alreadyDoneOpen',
      'Triage found it already done; close the issue if you agree',
    );
  }
  if (run.triage?.decision === 'not_actionable') {
    return t(
      'factoryBoard.waiting.notActionableOpen',
      'Triage found nothing to change in the code; close the issue if you agree',
    );
  }
  return askedOnIssueText(t, run);
}

/** What triage asked on the issue: a split, its questions, or just that it asked. */
function askedOnIssueText(t: TFunction, run: WaitingRun): string {
  const triage = run.triage;
  const items = triage?.items?.length ?? 0;
  if (triage?.decision === 'too_big' && items > 0) {
    return t('factoryBoard.waiting.split', 'Triage proposed a split into {{count}} parts', {
      count: items,
    });
  }
  const count = triage?.decision === 'needs_info' ? items : 0;
  return count > 0
    ? t('factoryBoard.waiting.questions', 'Triage asked {{count}} questions on the issue', {
        count,
      })
    : t('factoryBoard.waiting.needsInfo', 'Triage asked on the issue');
}

/** A run whose issue's work is all in existing issues: which ones. */
function trackedByText(t: TFunction, run: WaitingRun): string | null {
  const existing = run.triage?.existing ?? [];
  if (existing.length === 0) return null;
  return t('factoryBoard.waiting.trackedBy', 'Tracked by {{issues}}', {
    issues: existing.map((issue) => `#${issue}`).join(', '),
  });
}

function doneText(t: TFunction, run: WaitingRun): string | null {
  if (run.triage?.decision === 'already_done') {
    return t('factoryBoard.waiting.alreadyDone', 'Already done: the factory closed the issue');
  }
  if (run.triage?.decision === 'not_actionable') {
    return t(
      'factoryBoard.waiting.notActionable',
      'Nothing to change in the code: the factory closed the issue',
    );
  }
  const parts = run.triage?.splitInto ?? [];
  if (parts.length === 0) return trackedByText(t, run);
  return t('factoryBoard.waiting.splitInto', 'Split into {{issues}}', {
    issues: parts.map((issue) => `#${issue}`).join(', '),
  });
}

function failedText(t: TFunction, run: WaitingRun): string {
  return run.reason
    ? factoryRunReasonText(t, run.reason)
    : t('factoryBoard.waiting.failed', 'Failed');
}

function waitingHumanText(t: TFunction, run: WaitingRun): string {
  if (isFactoryRunUnsavedWork(run)) {
    return t('factoryBoard.waiting.unsaved', 'No commit, but unsaved work in its checkout');
  }
  if (isFactoryRunNotPushed(run)) {
    return t('factoryBoard.waiting.notPushed', 'Committed in its checkout, but never pushed');
  }
  return run.reason
    ? factoryRunReasonText(t, run.reason)
    : t('factoryBoard.waiting.person', 'Waiting for a person');
}

/** A run in flight waits on nothing a person does, unless its runner interrupted its step. */
function inFlightText(t: TFunction, run: WaitingRun): string | null {
  return run.reason?.kind === 'runner-interrupted' ? factoryRunReasonText(t, run.reason) : null;
}

const WAITING_TEXT: Partial<
  Record<FactoryRun['state'], (t: TFunction, run: WaitingRun) => string | null>
> = {
  requested: (t, run) => (run.waitReason ? factoryWaitReasonText(t, run.waitReason) : null),
  needs_info: needsInfoText,
  needs_spec: needsSpecText,
  done: doneText,
  no_change: (t) =>
    t('factoryBoard.waiting.noChange', 'Nothing to change: the issue needs a person'),
  failed: failedText,
  waiting_human: waitingHumanText,
  triaging: inFlightText,
  working: inFlightText,
  fixing: inFlightText,
  reviewing: inFlightText,
};

export function factoryRunWaitingText(t: TFunction, run: WaitingRun): string | null {
  return WAITING_TEXT[run.state]?.(t, run) ?? null;
}
