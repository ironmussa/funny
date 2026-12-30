/**
 * The Spec section of a run's detail panel (openspec factory-spec-stage): the
 * spec writer's open questions with a link to its thread, or its draft with
 * Approve, or the approved spec with who approved it and when. A spec reads in
 * the `to-spec` template's order (openspec factory-spec-node). A draft is agent
 * output a member approves: its Markdown is escaped, so all of it is seen.
 */
import type { FactorySpec } from '@funny/shared/contracts/factory';
import { Check, FileText, MessageCircleQuestion } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import {
  EventCard,
  EventCardBar,
  EventCardBody,
  EventCardTitle,
} from '@/components/thread/EventCard';
import { FactoryAnswerCard } from '@/components/thread/FactoryAnswerCard';
import { SpecApprovalSections } from '@/components/thread/SpecApprovalSections';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { approveFactorySpec, reopenFactorySpec } from '@/data/factory/actions';
import { useCanSteerProject } from '@/data/projects/hooks';
import type { FactoryQueueRun } from '@/lib/api/factory';
import { toastError } from '@/lib/toast-error';
import { useAuthStore } from '@/stores/auth-store';

import { ThreadLink } from './sections';
import { useRunMarkdown } from './use-run-markdown';

/** States from which a member may reopen an approved spec (the server decides again). */
const REOPENABLE = new Set<FactoryQueueRun['state']>([
  'requested',
  'waiting_human',
  'failed',
  'no_change',
  'stopped',
]);

/** Whether the run has a spec section to show. */
export const hasFactoryRunSpec = (run: Pick<FactoryQueueRun, 'spec'>): boolean => Boolean(run.spec);

type SpecTone = 'attention' | 'approved' | 'idle';

function SpecIcon({ tone }: { tone: SpecTone }) {
  if (tone === 'attention') {
    return <MessageCircleQuestion className="icon-sm text-status-warning shrink-0" aria-hidden />;
  }
  if (tone === 'approved') {
    return <Check className="icon-sm text-status-success shrink-0" aria-hidden />;
  }
  return <FileText className="icon-sm text-muted-foreground shrink-0" aria-hidden />;
}

/** The frame of the spec, in the look of the cards of a thread. */
function SpecCard({
  tone,
  title,
  testId,
  aside,
  children,
}: {
  tone: SpecTone;
  title: string;
  testId: string;
  aside: ReactNode;
  children?: ReactNode;
}) {
  return (
    <EventCard tone={tone === 'attention' ? 'warning' : 'default'} padding="none">
      <EventCardBar>
        <SpecIcon tone={tone} />
        <EventCardTitle className="min-w-0 break-words" data-testid={testId}>
          {title}
        </EventCardTitle>
        {aside && <div className="ml-auto shrink-0">{aside}</div>}
      </EventCardBar>
      {children}
    </EventCard>
  );
}

function SpecDraftCard({
  draft,
  revision,
  canSteer,
  busy,
  aside,
  renderBody,
  onApprove,
}: {
  draft: FactorySpec;
  revision: number;
  canSteer: boolean;
  busy: boolean;
  aside: ReactNode;
  renderBody: (body: string) => ReactNode;
  onApprove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <SpecCard
      tone="attention"
      title={t('factorySpec.draftBadge', 'Draft {{revision}} waits for approval', { revision })}
      testId="factory-spec-draft"
      aside={aside}
    >
      <SpecApprovalSections spec={draft} renderBody={renderBody} />
      {canSteer && (
        <EventCardBody className="flex justify-end">
          <Button size="xs" disabled={busy} onClick={onApprove} data-testid="factory-spec-approve">
            {t('factorySpec.approve', 'Approve spec')}
          </Button>
        </EventCardBody>
      )}
    </SpecCard>
  );
}

function SpecApprovedCard({
  approved,
  currentUserId,
  canReopen,
  busy,
  aside,
  renderBody,
  onReopen,
}: {
  approved: NonNullable<NonNullable<FactoryQueueRun['spec']>['approved']>;
  currentUserId: string | undefined;
  canReopen: boolean;
  busy: boolean;
  aside: ReactNode;
  renderBody: (body: string) => ReactNode;
  onReopen: () => void;
}) {
  const { t } = useTranslation();
  const at = new Date(approved.at).toLocaleString();
  return (
    <SpecCard
      tone="approved"
      title={
        approved.by === currentUserId
          ? t('factorySpec.approvedByYou', 'Approved by you, {{at}}', { at })
          : t('factorySpec.approvedByMember', 'Approved by a member, {{at}}', { at })
      }
      testId="factory-spec-approved"
      aside={aside}
    >
      <SpecApprovalSections spec={approved.spec} renderBody={renderBody} />
      {canReopen && (
        <EventCardBody className="flex justify-end">
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={onReopen}
            data-testid="factory-spec-reopen"
          >
            {t('factorySpec.reopen', 'Reopen spec')}
          </Button>
        </EventCardBody>
      )}
    </SpecCard>
  );
}

/** The spec writer has nothing to show yet, or its last turn gave no valid spec. */
function SpecWaitingStatus({
  hasProblem,
  hasLatest,
  aside,
}: {
  hasProblem: boolean;
  hasLatest: boolean;
  aside: ReactNode;
}) {
  const { t } = useTranslation();
  if (hasProblem) {
    return (
      <SpecCard
        tone="attention"
        title={t(
          'factorySpec.problem',
          'The spec writer gave no valid spec. Answer it in its thread, or retry the run to triage it again.',
        )}
        testId="factory-spec-problem"
        aside={aside}
      />
    );
  }
  if (!hasLatest) {
    return (
      <SpecCard
        tone="idle"
        title={t('factorySpec.writing', 'The spec writer is reading the issue and the code.')}
        testId="factory-spec-writing"
        aside={aside}
      />
    );
  }
  return null;
}

function useSpecActions(projectId: string, runId: string, revision: number) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const approve = () => {
    setBusy(true);
    void approveFactorySpec(projectId, runId, revision)
      .andTee(() => toast.success(t('factory.toast.specApproved', 'Spec approved')))
      // A refusal reads the runs again: the newer draft replaces this one on screen.
      .orTee((error) => toastError(error, 'factoryApproveSpec'))
      .match(
        () => setBusy(false),
        () => setBusy(false),
      );
  };
  const reopen = () => {
    setBusy(true);
    void reopenFactorySpec(projectId, runId)
      .andTee(() => toast.success(t('factory.toast.specReopened', 'Spec reopened for changes')))
      .orTee((error) => toastError(error, 'factoryReopenSpec'))
      .match(
        () => setBusy(false),
        () => setBusy(false),
      );
  };
  return { busy, approve, reopen };
}

function SpecWaitingBody({
  spec,
  canSteer,
  busy,
  aside,
  renderBody,
  onApprove,
}: {
  spec: NonNullable<FactoryQueueRun['spec']>;
  canSteer: boolean;
  busy: boolean;
  aside: ReactNode;
  renderBody: (body: string) => ReactNode;
  onApprove: () => void;
}) {
  const latest = spec.latest;
  return (
    <>
      <SpecWaitingStatus
        hasProblem={Boolean(spec.problem)}
        hasLatest={Boolean(latest)}
        aside={aside}
      />
      {latest?.status === 'questions' && (
        <FactoryAnswerCard
          answer={{ role: 'spec', result: latest }}
          aside={aside}
          className="text-foreground"
          renderBody={renderBody}
        />
      )}
      {latest?.status === 'draft' && (
        <SpecDraftCard
          draft={latest.spec}
          revision={spec.revision}
          canSteer={canSteer}
          busy={busy}
          aside={aside}
          renderBody={renderBody}
          onApprove={onApprove}
        />
      )}
    </>
  );
}

export function RunSpec({ run }: { run: FactoryQueueRun }) {
  const { t } = useTranslation();
  const canSteer = useCanSteerProject(run.projectId);
  const currentUserId = useAuthStore((s) => s.user?.id);
  const renderBody = useRunMarkdown(run);
  const spec = run.spec;
  const { busy, approve, reopen } = useSpecActions(run.projectId, run.id, spec?.revision ?? 0);
  if (!spec) return null;
  const waiting = run.state === 'needs_spec';
  const threadLink = spec.threadId ? (
    <ThreadLink
      projectId={run.projectId}
      threadId={spec.threadId}
      label={t('factorySpec.thread', 'Spec thread')}
      testId="factory-spec-thread-link"
    />
  ) : null;

  return (
    <section className="flex flex-col gap-2 text-xs" data-testid="factory-run-detail-spec">
      {waiting ? (
        <SpecWaitingBody
          spec={spec}
          canSteer={canSteer}
          busy={busy}
          aside={threadLink}
          renderBody={renderBody}
          onApprove={approve}
        />
      ) : (
        spec.approved && (
          <SpecApprovedCard
            approved={spec.approved}
            currentUserId={currentUserId}
            canReopen={canSteer && REOPENABLE.has(run.state)}
            busy={busy}
            aside={threadLink}
            renderBody={renderBody}
            onReopen={reopen}
          />
        )
      )}
    </section>
  );
}
