/**
 * A factory run's detail popup (openspec factory-run-detail): the run's story
 * in pipeline order, every agent step linked to its thread. A pure view of one
 * listed run, so it follows the run as it changes.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { BranchBadge } from '@/components/BranchBadge';
import { CommitChip } from '@/components/CommitChip';
import { FactoryRunControls } from '@/components/thread/FactoryRunControls';
import { RegressionProofDetails } from '@/components/thread/FactoryRunProofCard';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { LabelBadge } from '@/components/ui/label-badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from '@/components/ui/toast';
import { answerFactoryGate } from '@/data/factory/actions';
import { useFactoryRunDetail, useFactoryRunGates } from '@/data/factory/hooks';
import type { FactoryQueueRun } from '@/lib/api/factory';
import {
  factoryRunBranchProblemText,
  factoryRunTitle,
  factoryRunRef,
} from '@/lib/factory-run-labels';
import { commitUrlOfPullRequest } from '@/lib/pull-request-url';
import { useThreadById } from '@/lib/thread-selectors';
import { toastError } from '@/lib/toast-error';
import { cn } from '@/lib/utils';

import { FactoryGateCard } from '../FactoryGateCard';
import { factoryRunCardThread } from '../FactoryRunCard';
import { FactoryRunDependencyNote } from '../FactoryRunDependencyNote';
import { FactoryRunIssueChip } from '../FactoryRunIssueChip';
import {
  type FactoryRunDependencyLookup,
  isFactoryRunStuck,
  NO_FACTORY_RUN_DEPENDENCIES,
  plainFactoryReason,
} from '../run-dependencies';
import { factoryRunStateChip } from '../run-state-chip';
import { factoryRunWaitingText } from '../run-waiting';
import { RunChangeKind } from './RunChangeKind';
import { RunFindings } from './RunFindings';
import { RunMergeCheck } from './RunMergeCheck';
import { RunSpec, hasFactoryRunSpec } from './RunSpec';
import { RunTimeline } from './RunTimeline';
import { DetailSection, RunReviews, RunRiskCi, RunThreads, RunTriage } from './sections';
import { factoryRunThreadLinks } from './thread-links';

function RunHeader({
  run,
  projectName,
}: {
  run: FactoryQueueRun;
  projectName: string | undefined;
}) {
  const { t } = useTranslation();
  const threadId = factoryRunCardThread(run);
  const thread = useThreadById(threadId);
  const state = factoryRunStateChip(t, run);
  return (
    <DialogHeader>
      <DialogTitle leading="snug" data-testid="factory-run-detail-title">
        {factoryRunTitle(t, run, thread?.title)}
      </DialogTitle>
      <DialogDescription asChild>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {projectName && <span>{projectName}</span>}
          <span data-testid="factory-run-detail-ref">
            {run.issueNumber === null ? (
              factoryRunRef(t, run)
            ) : (
              <FactoryRunIssueChip
                run={run}
                projectId={run.projectId}
                testId="factory-run-detail-issue"
              />
            )}
          </span>
          <LabelBadge tone={state.tone} data-testid="factory-run-detail-state">
            {state.label}
          </LabelBadge>
        </div>
      </DialogDescription>
    </DialogHeader>
  );
}

/** Which flow the run follows, then its steps: how long each took, and the ones not reached. */
function RunFlow({ run }: { run: FactoryQueueRun }) {
  const { t } = useTranslation();
  const hasTimings = (run.stepTimings ?? []).length > 0;
  if (run.flowSteps.length === 0 && !hasTimings) return null;
  const source =
    run.flowSource === 'repository'
      ? t('factory.flowSource.repository', 'repository')
      : t('factory.flowSource.builtIn', 'built-in');
  return (
    <DetailSection id="flow" title={t('factoryRunDetail.flow', 'Flow')}>
      {run.flowSteps.length > 0 && (
        <p>
          {run.flowName ?? t('factory.flowUnknown', 'flow')}
          {run.flowSource && ` · ${source}`}
          {run.flowCommit && (
            <>
              {' · '}
              <CommitChip
                sha={run.flowCommit}
                url={commitUrlOfPullRequest(run.prUrl, run.flowCommit)}
                className="align-middle"
              />
            </>
          )}
        </p>
      )}
      <RunTimeline run={run} />
    </DetailSection>
  );
}

/** The input values a run without an issue was started with (change flow-triggers). */
function RunInputs({ run }: { run: FactoryQueueRun }) {
  const { t } = useTranslation();
  const entries = Object.entries(run.inputs);
  if (entries.length === 0) return null;
  return (
    <DetailSection id="inputs" title={t('factoryRunDetail.inputs', 'Inputs')}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {entries.map(([name, value]) => (
          <div key={name} className="contents" data-testid={`factory-run-detail-input-${name}`}>
            <dt className="text-muted-foreground font-mono">{name}</dt>
            <dd className="text-foreground break-words">{value}</dd>
          </div>
        ))}
      </dl>
    </DetailSection>
  );
}

/** One row of the branches section: a label and a branch, or a dash when not known. */
function BranchRow({ label, branch, id }: { label: string; branch: string | null; id: string }) {
  return (
    <div className="contents" data-testid={`factory-run-detail-branch-${id}`}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">
        {branch ? <BranchBadge branch={branch} size="sm" /> : <span>—</span>}
      </dd>
    </div>
  );
}

/**
 * Where the run's change goes, in full (issue #618): its base, its head, the
 * base of its pull request as the factory last saw it, and the problem the
 * server found with them.
 */
function RunBranches({ run }: { run: FactoryQueueRun }) {
  const { t } = useTranslation();
  const problem = run.branchProblem;
  return (
    <DetailSection id="branches" title={t('factoryRunDetail.branches', 'Branches')}>
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1">
        <BranchRow
          id="base"
          label={t('factoryRunDetail.baseBranch', 'Base')}
          branch={run.baseBranch}
        />
        <BranchRow
          id="head"
          label={t('factoryRunDetail.headBranch', 'Head')}
          branch={run.headBranch}
        />
        {run.prUrl && (
          <BranchRow
            id="pr-base"
            label={t('factoryRunDetail.prBase', 'Pull request base')}
            branch={run.prBase}
          />
        )}
      </dl>
      {problem && (
        <p
          className={cn(
            'break-words',
            problem.kind === 'base-missing' ? 'text-status-error' : 'text-status-warning',
          )}
          data-testid="factory-run-detail-branch-problem"
          data-problem={problem.kind}
        >
          {factoryRunBranchProblemText(t, problem)}
        </p>
      )}
    </DetailSection>
  );
}

interface DependencyProps {
  dependencies: FactoryRunDependencyLookup;
  onSelect: (run: FactoryQueueRun) => void;
}

function RunOutcome({ run, dependencies, onSelect }: { run: FactoryQueueRun } & DependencyProps) {
  const { t } = useTranslation();
  const waiting = factoryRunWaitingText(t, run);
  const text = waiting ? plainFactoryReason(waiting) : null;
  const deps = dependencies.of(run);
  if (!text && deps.blockedBy.length === 0 && deps.blocks.length === 0) return null;
  return (
    <DetailSection id="outcome" title={t('factoryRunDetail.outcome', 'Why it stopped')}>
      {text && (
        <p
          className={cn(
            'break-words whitespace-pre-wrap',
            isFactoryRunStuck(run) ? 'text-status-warning' : 'text-foreground',
          )}
        >
          {text}
        </p>
      )}
      <FactoryRunDependencyNote
        run={run}
        dependencies={dependencies}
        onSelect={onSelect}
        testIdPrefix="factory-run-detail-deps"
      />
    </DetailSection>
  );
}

/** The open issues the issue's text names as blockers and nobody linked (issue #798). */
function RunUnlinkedBlockers({ run }: { run: FactoryQueueRun }) {
  const { t } = useTranslation();
  const unlinked = run.unlinkedBlockers?.unlinked ?? [];
  if (unlinked.length === 0) return null;
  return (
    <DetailSection
      id="unlinked-blockers"
      title={t('factoryRunDetail.unlinkedBlockers.title', 'Blockers not linked')}
    >
      <p className="break-words">
        {t(
          'factoryRunDetail.unlinkedBlockers.text',
          'These issues are named in the text of the issue, under "Blocked by", but are not linked to it as blockers: {{issues}}. The factory does not wait for them.',
          { issues: unlinked.map((number) => `#${number}`).join(', ') },
        )}
      </p>
    </DetailSection>
  );
}

type RunDetailTab = 'flow' | 'triage' | 'spec' | 'proof' | 'reviews' | 'risk' | 'threads';

function hasFlowContent(run: FactoryQueueRun): boolean {
  return (
    run.flowSteps.length > 0 ||
    (run.stepTimings ?? []).length > 0 ||
    Object.keys(run.inputs).length > 0
  );
}

function hasRiskContent(run: FactoryQueueRun): boolean {
  return Boolean(run.risk || run.mergeApproval) || run.metrics.ciRounds > 0;
}

/**
 * The tabs a run has, in pipeline order: one per section with something to
 * show. Triage, the proof and the reviews judge a change against an issue.
 */
function runDetailTabs(run: FactoryQueueRun): RunDetailTab[] {
  const judged = run.issueNumber !== null;
  const tabs: [RunDetailTab, boolean][] = [
    ['flow', hasFlowContent(run)],
    ['triage', judged && Boolean(run.triage)],
    ['spec', judged && hasFactoryRunSpec(run)],
    ['proof', judged && Boolean(run.regressionProof)],
    ['reviews', judged && run.reviews.length > 0],
    ['risk', hasRiskContent(run)],
    ['threads', factoryRunThreadLinks(run).length > 0],
  ];
  return tabs.flatMap(([tab, shown]) => (shown ? [tab] : []));
}

function RunDetailTabContent({ run, tab }: { run: FactoryQueueRun; tab: RunDetailTab }) {
  switch (tab) {
    case 'flow':
      return (
        <>
          <RunFlow run={run} />
          <RunInputs run={run} />
        </>
      );
    case 'triage':
      return <RunTriage run={run} />;
    case 'spec':
      return <RunSpec run={run} />;
    case 'proof':
      return run.regressionProof ? (
        <>
          <RegressionProofDetails
            proof={run.regressionProof}
            projectId={run.projectId}
            prUrl={run.prUrl}
          />
          {/* A flow without triage has no triage tab to say the kind in. */}
          {!run.triage && <RunChangeKind run={run} />}
        </>
      ) : null;
    case 'reviews':
      return <RunReviews run={run} />;
    case 'risk':
      return <RunRiskCi run={run} />;
    case 'threads':
      return <RunThreads run={run} />;
  }
}

/** One tab per section; the header and why the run stopped stay above them. */
function RunDetailTabs({ run }: { run: FactoryQueueRun }) {
  const { t } = useTranslation();
  const tabs = runDetailTabs(run);
  if (tabs.length === 0) return null;
  const labels: Record<RunDetailTab, string> = {
    flow: t('factoryRunDetail.flow', 'Flow'),
    triage: t('factoryRunDetail.triageTab', 'Triage'),
    spec: t('factoryRunDetail.specTab', 'Spec'),
    proof: t('factoryRunDetail.proofTab', 'Proof'),
    reviews: t('factoryRunDetail.reviewsTab', 'Reviews'),
    risk: t('factoryRunDetail.riskTab', 'Risk · CI'),
    threads: t('factoryRunDetail.threads', 'Agent threads'),
  };
  return (
    // Keyed by run: another run opens on its first tab.
    <Tabs key={run.id} defaultValue={tabs[0]} className="flex min-w-0 flex-col">
      <TabsList
        variant="underline"
        size="sm"
        className="w-full min-w-0 justify-start overflow-x-auto"
        data-testid="factory-run-detail-tabs"
      >
        {tabs.map((tab) => (
          <TabsTrigger
            key={tab}
            value={tab}
            variant="underline"
            size="sm"
            data-testid={`factory-run-detail-tab-${tab}`}
          >
            {labels[tab]}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((tab) => (
        <TabsContent key={tab} value={tab} className="mt-3">
          <RunDetailTabContent run={run} tab={tab} />
        </TabsContent>
      ))}
    </Tabs>
  );
}

function RunGates({ run }: { run: FactoryQueueRun }) {
  const { t } = useTranslation();
  const gates = useFactoryRunGates(run.projectId, run.id);
  const [busyId, setBusyId] = useState<string | null>(null);
  if (gates.length === 0) return null;
  const answer = async (
    gateId: string,
    decision: 'approved' | 'rejected',
    comment?: string,
    expectedSha?: string | null,
  ) => {
    setBusyId(gateId);
    await answerFactoryGate(run.id, {
      projectId: run.projectId,
      runId: run.id,
      gateId,
      decision,
      comment,
      expectedSha: expectedSha ?? undefined,
    })
      .andTee(() =>
        toast.success(
          decision === 'approved'
            ? t('factory.toast.gateApproved', 'Gate approved')
            : t('factory.toast.gateRejected', 'Gate rejected'),
        ),
      )
      // Without it a refused answer left the card as it was, with no word why.
      .orTee((error) => toastError(error, 'factory'));
    setBusyId(null);
  };
  return (
    <div className="flex flex-col gap-2">
      {gates.map((gate) => (
        <FactoryGateCard
          key={gate.id}
          gate={gate}
          prUrl={run.prUrl}
          submitting={busyId === gate.id}
          onAnswer={(decision, comment) => {
            void answer(gate.id, decision, comment, gate.headSha);
          }}
        />
      ))}
    </div>
  );
}

function FactoryRunDetailBody({
  run,
  projectName,
  dependencies,
  onSelect,
}: {
  run: FactoryQueueRun;
  projectName: string | undefined;
} & DependencyProps) {
  // The listed run has no review findings, proof output nor text of triage's contract.
  const detail = useFactoryRunDetail(run.projectId, run.id);
  const displayRun = detail
    ? {
        ...run,
        triage: detail.triage,
        reviews: detail.reviews,
        regressionProof: detail.regressionProof,
      }
    : run;

  return (
    <div className="flex flex-col gap-4">
      <RunHeader run={displayRun} projectName={projectName} />
      <div className="flex flex-wrap items-center gap-1">
        <FactoryRunControls
          projectId={displayRun.projectId}
          run={displayRun}
          testId={(button) => `factory-run-detail-${button}`}
        />
      </div>
      <RunOutcome run={displayRun} dependencies={dependencies} onSelect={onSelect} />
      <RunUnlinkedBlockers run={displayRun} />
      <RunMergeCheck run={displayRun} />
      <RunBranches run={displayRun} />
      <RunGates run={displayRun} />
      <RunFindings run={displayRun} />
      <RunDetailTabs run={displayRun} />
    </div>
  );
}

/** Without the run list there is no other run to open. */
const ignoreSelect = () => {};

export function FactoryRunDetail({
  run,
  projectName,
  onClose,
  dependencies = NO_FACTORY_RUN_DEPENDENCIES,
  onSelect = ignoreSelect,
}: {
  run: FactoryQueueRun | undefined;
  projectName: string | undefined;
  onClose: () => void;
  /** How the listed runs hold each other back, and how to open another run. */
  dependencies?: FactoryRunDependencyLookup;
  onSelect?: (run: FactoryQueueRun) => void;
}) {
  return (
    <Dialog open={run !== undefined} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="block max-h-[85vh] max-w-3xl overflow-y-auto"
        data-testid="factory-run-detail"
      >
        {run && (
          <FactoryRunDetailBody
            run={run}
            projectName={projectName}
            dependencies={dependencies}
            onSelect={onSelect}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
