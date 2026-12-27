/**
 * A factory run's actions: open its pull request, and the member's controls
 * (retry a failed or parked run, approve merging a high-risk change the
 * factory held, split a run parked as too large into the issues triage
 * proposed, stop one that has not ended). Shared by the
 * project's run list, the footer indicator's popover and the failure card in
 * the thread. Renders the buttons only; the caller lays them out.
 */
import { lintCleanupSource, lintCleanupVetoed } from '@funny/shared/contracts/factory';
import type { TFunction } from 'i18next';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { PRBadge } from '@/components/PRBadge';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import {
  approveFactoryMerge,
  closeFactoryReplacedPr,
  controlFactoryRun,
  holdFactoryRun,
  markFactoryRunDone,
  releaseFactoryRun,
  setFactoryRunChangeKind,
  setFactoryRunLintCleanup,
} from '@/data/factory/actions';
import { useCanSteerProject } from '@/data/projects/hooks';
import type { FactoryRun } from '@/lib/api/factory';
import { ENDED_FACTORY_STATES, isFactoryRunAwaitingMergeApproval } from '@/lib/factory-run-labels';
import type { PRState } from '@/lib/git-icons';
import { pullRequestNumber } from '@/lib/pull-request-url';
import { toastError } from '@/lib/toast-error';

import { FactoryHoldDialog } from './FactoryHoldDialog';
import { useFactoryRetry } from './FactoryRetryDialog';
import { FactoryRiskReasons } from './FactoryRiskReasons';
import { FactoryRunText } from './FactoryRunText';

/**
 * Whether a retry is offered. The server decides it from the stored run: not
 * for a high-risk change waiting for the member's approval, which a retry
 * would not give.
 */
export function canRetryFactoryRun(run: Pick<FactoryRun, 'controls'>): boolean {
  return run.controls.includes('retry');
}

/** Whether a stop is offered (the server's answer): the run has not ended, a run on hold included. */
export function canStopFactoryRun(run: Pick<FactoryRun, 'controls'>): boolean {
  return run.controls.includes('stop');
}

/** The run that replaced a run: the newest run of the same issue. */
export type FactoryRunReplacement = Pick<FactoryRun, 'issueNumber' | 'prUrl' | 'state'>;

/**
 * Whether the member may close the pull request of a replaced run: the server
 * offers it (it ended without merging, a newer run of its issue replaced it,
 * and its pull request is not the newer run's), and GitHub says the pull
 * request is still open. The server decides it again before it closes anything.
 */
export function canCloseReplacedPr(run: Pick<FactoryRun, 'controls'>, prState: PRState): boolean {
  return run.controls.includes('close-replaced-pr') && prState === 'OPEN';
}

export type FactoryRunActionId =
  | 'approve-merge'
  | 'close-replaced-pr'
  | 'hold'
  | 'release'
  | 'lint-cleanup'
  | 'lint-cleanup-off'
  | 'tests-only'
  | 'mark-done'
  | 'split'
  | 'retry'
  | 'stop';

export interface FactoryRunAction {
  id: FactoryRunActionId;
  label: string;
  run: () => void;
}

/** One action a run offers, if any, and the confirmation dialog it opens. */
interface OfferedAction {
  action: FactoryRunAction | null;
  dialog: ReactNode;
}

/** The parts triage proposed for a run parked because its issue is too large; none otherwise. */
function factoryRunSplitParts(run: Pick<FactoryRun, 'state' | 'triage'>): string[] {
  if (run.state !== 'needs_info' || run.triage?.decision !== 'too_big') return [];
  return run.triage.items ?? [];
}

/**
 * Split a run parked as too large: the factory opens the parts triage proposed
 * as issues, behind a confirmation that lists them. No agent runs for it.
 */
function useSplitAction(projectId: string, run: FactoryRun): OfferedAction {
  const { t } = useTranslation();
  const [confirmingSplit, setConfirmingSplit] = useState(false);
  const parts = factoryRunSplitParts(run);
  if (parts.length === 0) return { action: null, dialog: null };
  const split = () =>
    void controlFactoryRun('split', projectId, run.id)
      .andTee(() => toast.success(t('factory.toast.split', 'Run split')))
      .orTee((error) => toastError(error, 'factory'));
  const named = (text: string) => (
    <FactoryRunText text={text} run={run} projectId={projectId} onGitHub />
  );
  const dialog = (
    <ConfirmDialog
      open={confirmingSplit}
      onOpenChange={setConfirmingSplit}
      title={named(t('factory.splitTitle', 'Split issue #{{issue}}?', { issue: run.issueNumber }))}
      description={named(
        t(
          'factory.splitBody',
          'The factory opens one issue per part, with the description of #{{issue}} for context, and queues them. #{{issue}} gets the list and leaves the factory. No agent runs for this.',
          { issue: run.issueNumber },
        ),
      )}
      warning={
        <ol className="list-decimal space-y-1.5 pl-4" data-testid="factory-split-parts">
          {parts.map((part) => (
            <li key={part}>{part}</li>
          ))}
        </ol>
      }
      confirmLabel={t('factory.split', 'Split into {{count}} issues', { count: parts.length })}
      cancelLabel={t('common.cancel', 'Cancel')}
      variant="default"
      onCancel={() => setConfirmingSplit(false)}
      onConfirm={() => {
        setConfirmingSplit(false);
        split();
      }}
    />
  );
  return {
    action: {
      id: 'split',
      label: t('factory.split', 'Split into {{count}} issues', { count: parts.length }),
      run: () => setConfirmingSplit(true),
    },
    dialog,
  };
}

/** The actions a run offers, and the confirmation dialogs they open. */
interface FactoryRunActions {
  actions: FactoryRunAction[];
  dialog: ReactNode;
}

/**
 * The member's veto of triage's lint-cleanup class: "Not a lint cleanup" on a
 * run triage classed as one, and, behind a confirmation, taking that back.
 * A member never classes a run as one: that comes from triage.
 */
function useLintCleanupAction(projectId: string, run: FactoryRun): OfferedAction {
  const { t } = useTranslation();
  const [confirmingLint, setConfirmingLint] = useState(false);
  const markLintCleanup = (on: boolean) =>
    void setFactoryRunLintCleanup(projectId, run.id, on)
      .andTee(() =>
        toast.success(
          on
            ? t('factory.toast.lintCleanupOn', 'Marked as lint cleanup')
            : t('factory.toast.lintCleanupOff', 'No longer a lint cleanup'),
        ),
      )
      .orTee((error) => toastError(error, 'factory'));
  const dialog = (
    <ConfirmDialog
      open={confirmingLint}
      onOpenChange={setConfirmingLint}
      title={t('factory.lintCleanupTitle', 'Treat this run as a lint cleanup again?')}
      description={t(
        'factory.lintCleanupBody',
        'Triage classed it as a lint cleanup of rules that cannot change behavior. Its size and the risks its contract names will no longer hold it: the factory merges it by itself once its checks, review and regression proof pass, whatever commits follow. It still waits for you if it touches a sensitive path, weakens a test, adds a lint suppression or changes the lint configuration.',
      )}
      confirmLabel={t('factory.lintCleanupConfirm', 'Treat as a lint cleanup')}
      cancelLabel={t('common.cancel', 'Cancel')}
      variant="default"
      onCancel={() => setConfirmingLint(false)}
      onConfirm={() => {
        setConfirmingLint(false);
        markLintCleanup(true);
      }}
    />
  );
  if (ENDED_FACTORY_STATES.has(run.state)) return { action: null, dialog: null };
  if (lintCleanupSource(run) !== null) {
    return {
      action: {
        id: 'lint-cleanup-off',
        label: t('factory.lintCleanupOff', 'Not a lint cleanup'),
        run: () => markLintCleanup(false),
      },
      dialog: null,
    };
  }
  if (!lintCleanupVetoed(run)) return { action: null, dialog: null };
  return {
    action: {
      id: 'lint-cleanup',
      label: t('factory.lintCleanup', 'Lint cleanup'),
      run: () => setConfirmingLint(true),
    },
    dialog,
  };
}

/**
 * Archive (the `mark-done` control): a run that ended with no change, or was
 * stopped, stayed on the board for a person; the member says nothing more is
 * needed, and the run leaves the board with the factory's label off its issue.
 */
function useArchiveAction(projectId: string, run: FactoryRun): OfferedAction {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  if (!run.controls.includes('mark-done')) return { action: null, dialog: null };
  return {
    action: {
      id: 'mark-done',
      label: t('factory.archive', 'Archive'),
      run: () => setConfirming(true),
    },
    dialog: (
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('factory.archiveTitle', 'Archive this run?')}
        description={t(
          'factory.archiveBody',
          "It leaves the board, and the factory's label comes off its issue so the factory does not take it again. Its pull request and threads are left as they are.",
        )}
        confirmLabel={t('factory.archive', 'Archive')}
        cancelLabel={t('common.cancel', 'Cancel')}
        variant="default"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          void markFactoryRunDone(projectId, run.id)
            .andTee(() => toast.success(t('factory.toast.archived', 'Run archived')))
            .orTee((error) => toastError(error, 'factory'));
        }}
      />
    ),
  };
}

/**
 * Stop ends the run (it does not pause it): its threads stop and the
 * factory's label comes off its issue. Said before it happens, with the way
 * back: a stopped run can be retried, with its pull request and branch.
 */
function useStopAction(projectId: string, run: FactoryRun): OfferedAction {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  if (!canStopFactoryRun(run)) return { action: null, dialog: null };
  return {
    action: { id: 'stop', label: t('factory.stop', 'Stop'), run: () => setConfirming(true) },
    dialog: (
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('factory.stopTitle', 'Stop this run?')}
        description={t(
          'factory.stopBody',
          "The run ends: its agents stop and the factory's label comes off its issue. Its pull request and branch are kept, and you can retry it later to take it up again.",
        )}
        confirmLabel={t('factory.stop', 'Stop')}
        cancelLabel={t('common.cancel', 'Cancel')}
        variant="destructive"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          void controlFactoryRun('stop', projectId, run.id)
            .andTee(() => toast.success(t('factory.toast.stopped', 'Run stopped')))
            .orTee((error) => toastError(error, 'factory'));
        }}
      />
    ),
  };
}

/**
 * Put a run on hold (with the member's reason, asked in a dialog) when it
 * waits for a person or ended without merging, or release one on hold.
 */
function useHoldAction(projectId: string, run: FactoryRun): OfferedAction {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  if (run.controls.includes('release')) {
    return {
      action: {
        id: 'release',
        label: t('factory.release', 'Release'),
        run: () =>
          void releaseFactoryRun(projectId, run.id)
            .andTee(() => toast.success(t('factory.toast.released', 'Run sent back to the queue')))
            .orTee((error) => toastError(error, 'factory')),
      },
      dialog: null,
    };
  }
  if (!run.controls.includes('hold')) return { action: null, dialog: null };
  return {
    action: { id: 'hold', label: t('factory.hold', 'Put on hold'), run: () => setAsking(true) },
    dialog: (
      <FactoryHoldDialog
        open={asking}
        onOpenChange={setAsking}
        projectId={projectId}
        run={run}
        onConfirm={(reason) => {
          setAsking(false);
          void holdFactoryRun(projectId, run.id, reason)
            .andTee(() => toast.success(t('factory.toast.held', 'Run put on hold')))
            .orTee((error) => toastError(error, 'factory'));
        }}
      />
    ),
  };
}

function replacedPullRequests(
  run: FactoryRun,
  prNumber: number,
  prState: PRState,
  replacedBy: FactoryRunReplacement | null | undefined,
  newerPr: number | null,
) {
  const refs: Array<{ number: number; url: string; state: PRState }> = [];
  if (run.prUrl) refs.push({ number: prNumber, url: run.prUrl, state: prState });
  if (replacedBy?.prUrl && newerPr !== null) {
    refs.push({
      number: newerPr,
      url: replacedBy.prUrl,
      state: replacedBy.state === 'merged' ? 'MERGED' : 'OPEN',
    });
  }
  return refs;
}

function closeReplacedPrDescription(
  t: TFunction,
  issue: number | null,
  pr: number,
  newer: number | null,
): string {
  if (newer === null) {
    return t(
      'factory.closeReplacedPrBodyNoPr',
      'A newer run of issue #{{issue}} replaced this run. The factory comments on #{{pr}}, closes it and deletes its branch.',
      { issue, pr },
    );
  }
  return t(
    'factory.closeReplacedPrBody',
    'A newer run of issue #{{issue}} replaced this run with #{{newer}}. The factory comments on #{{pr}} with a link to #{{newer}}, closes it and deletes its branch.',
    { issue, pr, newer },
  );
}

/**
 * Close the pull request a replaced run left open, behind a confirmation that
 * names the newer run's pull request. The branch is deleted with it.
 */
function useCloseReplacedPrAction(
  projectId: string,
  run: FactoryRun,
  replacedBy: FactoryRunReplacement | null | undefined,
  prState: PRState,
): OfferedAction {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  const prNumber = run.prUrl ? pullRequestNumber(run.prUrl) : null;
  if (prNumber === null || !canCloseReplacedPr(run, prState)) {
    return { action: null, dialog: null };
  }
  const newerPr = replacedBy?.prUrl ? pullRequestNumber(replacedBy.prUrl) : null;
  const close = () =>
    void closeFactoryReplacedPr(projectId, run.id, prNumber)
      .andTee(() => toast.success(t('factory.toast.prClosed', 'Pull request closed')))
      .orTee((error) => toastError(error, 'factory'));
  const pullRequests = replacedPullRequests(run, prNumber, prState, replacedBy, newerPr);
  const named = (text: string) => (
    <FactoryRunText
      text={text}
      run={run}
      projectId={projectId}
      pullRequests={pullRequests}
      onGitHub
    />
  );
  const dialog = (
    <ConfirmDialog
      open={confirming}
      onOpenChange={setConfirming}
      title={named(
        t('factory.closeReplacedPrTitle', 'Close pull request #{{pr}}?', { pr: prNumber }),
      )}
      description={named(closeReplacedPrDescription(t, run.issueNumber, prNumber, newerPr))}
      confirmLabel={t('factory.closeReplacedPr', 'Close pull request')}
      cancelLabel={t('common.cancel', 'Cancel')}
      onCancel={() => setConfirming(false)}
      onConfirm={() => {
        setConfirming(false);
        close();
      }}
    />
  );
  return {
    action: {
      id: 'close-replaced-pr',
      label: t('factory.closeReplacedPr', 'Close pull request'),
      run: () => setConfirming(true),
    },
    dialog,
  };
}

/**
 * The member's approval of a high-risk change the factory holds, behind a
 * confirmation that names the commit and why it is held.
 */
function useApproveMergeAction(projectId: string, run: FactoryRun): OfferedAction {
  const { t } = useTranslation();
  const [confirmingMerge, setConfirmingMerge] = useState(false);
  // The commit the dialog names is the one approved: the server refuses another.
  const approve = () =>
    void approveFactoryMerge(projectId, run.id, run.risk?.headSha ?? '')
      .andTee(() => toast.success(t('factory.toast.mergeApproved', 'Merge approved')))
      .orTee((error) =>
        // Its conflict has its own message: the run is held on another commit now.
        toastError(error, 'factoryApprove'),
      );
  const awaitsApproval = isFactoryRunAwaitingMergeApproval(run);
  const reasons = run.risk?.reasons ?? [];
  const dialog = awaitsApproval ? (
    <ConfirmDialog
      open={confirmingMerge}
      onOpenChange={setConfirmingMerge}
      title={t('factory.approveMergeTitle', 'Merge this high-risk change?')}
      description={
        <FactoryRunText
          run={run}
          projectId={projectId}
          commits={run.risk ? [run.risk.headSha] : []}
          onGitHub
          text={t(
            'factory.approveMergeBody',
            'The factory will merge commit {{sha}} of issue #{{issue}} once its checks, review and regression proof still pass. A new commit on the branch needs a new approval.',
            { sha: run.risk?.headSha.slice(0, 7) ?? '', issue: run.issueNumber },
          )}
        />
      }
      details={
        reasons.length > 0 ? (
          <FactoryRiskReasons
            reasons={reasons}
            prUrl={run.prUrl}
            testId="factory-approve-merge-reasons"
          />
        ) : undefined
      }
      confirmLabel={t('factory.approveMerge', 'Approve and merge')}
      cancelLabel={t('common.cancel', 'Cancel')}
      variant="default"
      onCancel={() => setConfirmingMerge(false)}
      onConfirm={() => {
        setConfirmingMerge(false);
        approve();
      }}
    />
  ) : null;
  if (!awaitsApproval) return { action: null, dialog: null };
  return {
    action: {
      id: 'approve-merge',
      label: t('factory.approveMerge', 'Approve and merge'),
      run: () => setConfirmingMerge(true),
    },
    dialog,
  };
}

/** On a run whose proof cannot run because only tests changed: say that this is all it is. */
function useTestsOnlyAction(projectId: string, run: FactoryRun): FactoryRunAction | null {
  const { t } = useTranslation();
  if (run.state !== 'waiting_human' || run.reason?.kind !== 'proof-impossible') return null;
  return {
    id: 'tests-only',
    label: t('factory.testsOnly', 'Only tests change'),
    run: () =>
      void setFactoryRunChangeKind(projectId, run.id, 'tests')
        .andTee(() => toast.success(t('factory.toast.changeKind', 'Kind of change set')))
        .orTee((error) => toastError(error, 'factory')),
  };
}

/**
 * What the member may do to a run now, in the order they are offered, and the
 * confirmation dialogs they open. The dialogs are returned apart so a menu can
 * close without taking them along: render them outside the menu.
 */
export function useFactoryRunActions(
  projectId: string,
  run: FactoryRun,
  replaced: { by: FactoryRunReplacement | null | undefined; prState: PRState } = {
    by: null,
    prState: 'OPEN',
  },
): FactoryRunActions {
  const { t } = useTranslation();
  const canSteer = useCanSteerProject(projectId);
  const retry = useFactoryRetry();
  const approval = useApproveMergeAction(projectId, run);
  const split = useSplitAction(projectId, run);
  const lint = useLintCleanupAction(projectId, run);
  const testsOnly = useTestsOnlyAction(projectId, run);
  const archive = useArchiveAction(projectId, run);
  const stop = useStopAction(projectId, run);
  const hold = useHoldAction(projectId, run);
  const closePr = useCloseReplacedPrAction(projectId, run, replaced.by, replaced.prState);
  if (!canSteer) return { actions: [], dialog: null };
  const offered: Array<FactoryRunAction | null> = [
    approval.action,
    split.action,
    lint.action,
    testsOnly,
    archive.action,
    closePr.action,
  ];
  if (canRetryFactoryRun(run)) {
    offered.push({
      id: 'retry',
      label: t('factory.retry', 'Retry'),
      run: () => retry.retry([{ projectId, run }]),
    });
  }
  offered.push(stop.action);
  // Last: a run that cannot go on until something outside it changes.
  offered.push(hold.action);
  return {
    actions: offered.flatMap((action) => (action ? [action] : [])),
    dialog: (
      <>
        {approval.dialog}
        {split.dialog}
        {lint.dialog}
        {archive.dialog}
        {stop.dialog}
        {closePr.dialog}
        {hold.dialog}
        {retry.dialog}
      </>
    ),
  };
}

const BUTTON_VARIANT: Record<FactoryRunActionId, 'default' | 'outline' | 'ghost'> = {
  'approve-merge': 'default',
  'close-replaced-pr': 'outline',
  'lint-cleanup': 'outline',
  'lint-cleanup-off': 'ghost',
  'mark-done': 'outline',
  hold: 'ghost',
  release: 'outline',
  split: 'outline',
  'tests-only': 'outline',
  retry: 'outline',
  stop: 'ghost',
};

export function FactoryRunControls({
  projectId,
  run,
  testId,
  children,
  showPullRequest = true,
}: {
  projectId: string;
  run: FactoryRun;
  /** False where the pull request is already shown (a kanban card's powerline). */
  showPullRequest?: boolean;
  /** The buttons' test ids, so several copies on one page stay apart. */
  testId: (button: 'pr' | FactoryRunActionId) => string;
  /** More links, between the pull request and the controls. */
  children?: ReactNode;
}) {
  const { actions, dialog } = useFactoryRunActions(projectId, run);
  const prNumber = run.prUrl ? pullRequestNumber(run.prUrl) : null;

  return (
    <>
      {/* The pull request the run opened, as the sidebar shows a thread's: state icon and number. */}
      {showPullRequest && run.prUrl && prNumber !== null && (
        <PRBadge
          prNumber={prNumber}
          prState={run.state === 'merged' ? 'MERGED' : 'OPEN'}
          prUrl={run.prUrl}
          projectId={projectId}
          variant="chip"
          data-testid={testId('pr')}
        />
      )}
      {children}
      {actions.map((action) => (
        <Button
          key={action.id}
          size="xs"
          variant={BUTTON_VARIANT[action.id]}
          data-testid={testId(action.id)}
          onClick={action.run}
        >
          {action.label}
        </Button>
      ))}
      {dialog}
    </>
  );
}
