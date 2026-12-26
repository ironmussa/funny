/**
 * The regression proof of a factory run's pull request, as a card in the run's
 * thread at the time it ran (change factory-quality-gates): the verdict, why, the
 * test files and commands that ran, and the output kept as evidence (on a
 * pass, the base's failing output; on a fail, the failing run's).
 */
import { FACTORY_RUN_UNMERGED_END_STATES } from '@funny/shared/contracts/factory';
import { ChevronRight, CornerDownRight, ShieldCheck, ShieldMinus, ShieldX } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { WithTooltip } from '@/components/ui/tooltip';
import { useFactoryRunForThread, useLaterRunOfIssue } from '@/data/factory/hooks';
import type { FactoryRegressionProof, FactoryRun } from '@/lib/api/factory';
import { factoryRunStateLabel } from '@/lib/factory-run-labels';
import { useThreadById } from '@/lib/thread-selectors';
import { isFactoryThread } from '@/lib/thread-variant';
import { cn } from '@/lib/utils';

import { EventCard, EventCardHeader } from './EventCard';

export function FactoryRunProofCard({ threadId }: { threadId?: string }) {
  const thread = useThreadById(threadId);
  if (!threadId || !thread?.projectId || !isFactoryThread(thread)) return null;
  return <FactoryRunProof projectId={thread.projectId} threadId={threadId} />;
}

/** The proof card of the run that started `threadId` in `projectId`, once a proof ran. */
export function FactoryRunProof({ projectId, threadId }: { projectId: string; threadId: string }) {
  const run = useFactoryRunForThread(projectId, threadId);
  const laterRun = useLaterRunOfIssue(projectId, run);
  if (!run?.regressionProof) return null;
  return (
    <RegressionProofDetails
      proof={run.regressionProof}
      laterRun={ENDED_UNMERGED.has(run.state) ? laterRun : null}
    />
  );
}

/** Ended without merging: a later run of the issue is what came of it. */
const ENDED_UNMERGED: ReadonlySet<FactoryRun['state']> = new Set(FACTORY_RUN_UNMERGED_END_STATES);

const VERDICT_STYLE = {
  pass: { Icon: ShieldCheck, tone: 'text-status-success', badge: 'secondary' },
  fail: { Icon: ShieldX, tone: 'text-destructive', badge: 'destructive' },
  skipped: { Icon: ShieldMinus, tone: 'text-muted-foreground', badge: 'outline' },
} as const;

/** Proved as a kind of change whose tests are not run without the change. */
const provedOnHeadOnly = (proof: FactoryRegressionProof): boolean =>
  proof.kind === 'tests' || proof.kind === 'cleanup';

/** One proof, shown in the run's thread. */
export function RegressionProofDetails({
  proof,
  laterRun,
}: {
  proof: FactoryRegressionProof;
  /** The run of the same issue that came after this one, when this one ended unmerged. */
  laterRun?: Pick<FactoryRun, 'issueNumber' | 'state' | 'prUrl'> | null;
}) {
  const { t } = useTranslation();
  const style = VERDICT_STYLE[proof.verdict];
  const onHeadOnly = provedOnHeadOnly(proof);
  const verdict = {
    pass: t('factory.proof.pass', 'Passed'),
    fail: t('factory.proof.fail', 'Failed'),
    skipped: t('factory.proof.skipped', 'Skipped'),
  }[proof.verdict];

  return (
    <EventCard
      tone={proof.verdict === 'fail' ? 'error' : 'default'}
      className="space-y-2"
      data-testid="factory-run-proof-card"
    >
      <EventCardHeader>
        <style.Icon className={cn('icon-sm shrink-0', style.tone)} />
        <span className="font-medium">{t('factory.proof.title', 'Regression proof')}</span>
        <Badge size="xs" variant={style.badge} data-testid="factory-run-proof-verdict">
          {verdict}
        </Badge>
        {onHeadOnly && (
          <span className="text-muted-foreground" data-testid="factory-run-proof-kind">
            {proof.kind === 'tests'
              ? t('factoryRunDetail.changeKind.tests', 'Tests only')
              : t('factoryRunDetail.changeKind.cleanup', 'Cleanup')}
          </span>
        )}
        <WithTooltip label={proof.headSha} variant="mono">
          <span className="text-muted-foreground ml-auto font-mono">
            {proof.headSha.slice(0, 7)}
          </span>
        </WithTooltip>
      </EventCardHeader>

      {proof.verdict === 'pass' && (
        <p className="text-muted-foreground" data-testid="factory-run-proof-summary">
          {onHeadOnly
            ? t(
                'factory.proof.headOnlySummary',
                'The changed tests pass every time on this commit. They were not run without the change, so this does not show that they catch a bug.',
              )
            : t(
                'factory.proof.passSummary',
                'The changed tests pass on this commit and fail without the fix.',
              )}
        </p>
      )}
      {proof.finding && (
        <p
          className="text-foreground break-words whitespace-pre-wrap"
          data-testid="factory-run-proof-finding"
        >
          {proof.finding}
        </p>
      )}

      <ProofFiles files={proof.files ?? []} />
      <ProofEvidence proof={proof} />
      {laterRun && <LaterRunNote run={laterRun} />}
    </EventCard>
  );
}

const PR_NUMBER = /\/pull\/(\d+)/;

/**
 * Says the proof belongs to a run that ended, and what the issue's later run
 * did, so a failed proof on a merged issue does not read as a merge despite it.
 */
function LaterRunNote({ run }: { run: Pick<FactoryRun, 'issueNumber' | 'state' | 'prUrl'> }) {
  const { t } = useTranslation();
  const prNumber = run.prUrl?.match(PR_NUMBER)?.[1];
  return (
    <p
      className="text-muted-foreground flex flex-wrap items-center gap-1 border-t pt-2"
      data-testid="factory-run-proof-later-run"
    >
      <CornerDownRight className="icon-xs shrink-0" />
      {t(
        'factory.proof.laterRun',
        'This run ended. Issue #{{issue}} was sent again as a later run: {{state}}',
        { issue: run.issueNumber, state: factoryRunStateLabel(t, run.state) },
      )}
      {run.prUrl && (
        <a
          href={run.prUrl}
          target="_blank"
          rel="noreferrer"
          className="text-foreground underline underline-offset-2"
          data-testid="factory-run-proof-later-run-pr"
        >
          {prNumber ? `#${prNumber}` : t('factory.proof.laterRunPr', 'pull request')}
        </a>
      )}
    </p>
  );
}

/** The changed test files the proof ran. */
function ProofFiles({ files }: { files: string[] }) {
  const { t } = useTranslation();
  if (files.length === 0) return null;
  return (
    <div className="space-y-0.5">
      <span className="text-muted-foreground">{t('factory.proof.files', 'Tests')}</span>
      <ul className="space-y-0.5" data-testid="factory-run-proof-files">
        {files.map((file) => (
          <WithTooltip key={file} label={file} variant="mono">
            <li className="truncate font-mono">{file}</li>
          </WithTooltip>
        ))}
      </ul>
    </div>
  );
}

/** The commands the proof ran and the end of their output, folded. */
function ProofEvidence({ proof }: { proof: FactoryRegressionProof }) {
  const { t } = useTranslation();
  const commands = proof.commands ?? [];
  if (commands.length === 0 && !proof.outputTail) return null;
  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="group text-muted-foreground hover:text-foreground flex items-center gap-1"
          data-testid="factory-run-proof-details-toggle"
        >
          <ChevronRight className="icon-xs transition-transform group-data-[state=open]:rotate-90" />
          {proof.verdict === 'pass' && !provedOnHeadOnly(proof)
            ? t('factory.proof.evidence', 'Commands and the failure without the fix')
            : t('factory.proof.details', 'Commands and output')}
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent asChild>
        <div className="mt-1 space-y-1">
          {commands.map((command) => (
            <pre
              key={command}
              className="bg-muted overflow-x-auto rounded px-2 py-1 font-mono text-[length:var(--code-font-size)]"
              data-testid="factory-run-proof-command"
            >
              {command}
            </pre>
          ))}
          {proof.outputTail && (
            <pre
              className="bg-muted max-h-64 overflow-auto rounded px-2 py-1 font-mono text-[length:var(--code-font-size)] whitespace-pre-wrap"
              data-testid="factory-run-proof-output"
            >
              {proof.outputTail}
            </pre>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
