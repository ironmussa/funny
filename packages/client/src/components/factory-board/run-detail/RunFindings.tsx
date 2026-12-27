/**
 * What a run's implementing agent noticed outside its ticket (openspec
 * project-orchestrator-tools, D10): kind, title, description, paths, and
 * whether it became an issue or was dismissed. A member dismisses an open one
 * with a reason. A finding never changes its run.
 */
import type { FactoryRunFinding } from '@funny/shared/contracts/factory-findings';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { RefText } from '@/components/RefText';
import { EventCard, EventCardBar, EventCardBody } from '@/components/thread/EventCard';
import { Button } from '@/components/ui/button';
import { FileChip } from '@/components/ui/chip';
import { Input } from '@/components/ui/input';
import { LabelBadge, type LabelBadgeTone } from '@/components/ui/label-badge';
import { toast } from '@/components/ui/toast';
import { dismissFactoryFinding } from '@/data/factory/actions';
import { useFactoryRunFindings } from '@/data/factory/hooks';
import type { FactoryQueueRun } from '@/lib/api/factory';
import { toastError } from '@/lib/toast-error';

import { FactoryRunIssueChip } from '../FactoryRunIssueChip';

const KIND_TONE: Record<FactoryRunFinding['kind'], LabelBadgeTone> = {
  bug: 'danger',
  'flaky-test': 'warning',
  debt: 'neutral',
  'follow-up': 'info',
};

export function FindingCard({
  finding,
  run,
  submitting = false,
  onDismiss,
}: {
  finding: FactoryRunFinding;
  run: FactoryQueueRun;
  submitting?: boolean;
  onDismiss: (reason: string) => void;
}) {
  const { t } = useTranslation();
  const [dismissing, setDismissing] = useState(false);
  const [reason, setReason] = useState('');
  return (
    <EventCard padding="none" data-testid={`factory-finding-${finding.id}`}>
      <EventCardBar>
        <LabelBadge tone={KIND_TONE[finding.kind]}>{finding.kind}</LabelBadge>
        <span className="text-foreground min-w-0 flex-1 font-medium break-words">
          {finding.title}
        </span>
      </EventCardBar>
      <EventCardBody className="space-y-2">
        {finding.detail ? (
          <p className="text-foreground whitespace-pre-wrap">{finding.detail}</p>
        ) : null}
        {finding.paths.length > 0 ? (
          <ul className="text-muted-foreground space-y-1">
            {finding.paths.map((path) => (
              <li key={path}>
                <FileChip name={path} type="file" wrap />
              </li>
            ))}
          </ul>
        ) : null}
        {finding.state === 'issue_opened' ? (
          <p className="text-muted-foreground" data-testid="factory-finding-issue">
            {finding.issueNumber ? (
              <RefText
                text={t('factory.finding.becameIssue', 'Became issue #{{number}}', {
                  number: finding.issueNumber,
                })}
                refs={[
                  {
                    text: `#${finding.issueNumber}`,
                    chip: (
                      <FactoryRunIssueChip
                        run={run}
                        projectId={run.projectId}
                        number={finding.issueNumber}
                        testId={`factory-finding-issue-${finding.id}`}
                      />
                    ),
                  },
                ]}
              />
            ) : (
              t('factory.finding.opening', 'Its issue is being opened')
            )}
          </p>
        ) : null}
        {finding.state === 'dismissed' ? (
          <p className="text-muted-foreground" data-testid="factory-finding-dismissed">
            {t('factory.finding.dismissed', 'Dismissed: {{reason}}', {
              reason: finding.dismissReason ?? '',
            })}
          </p>
        ) : null}
        {finding.state === 'open' && !dismissing ? (
          <div className="flex justify-end">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => setDismissing(true)}
              data-testid="factory-finding-dismiss"
            >
              {t('factory.finding.dismiss', 'Dismiss')}
            </Button>
          </div>
        ) : null}
        {finding.state === 'open' && dismissing ? (
          <div className="flex items-center gap-2">
            <Input
              size="xs"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={300}
              placeholder={t('factory.finding.reason', 'Why (a duplicate, already tracked…)')}
              data-testid="factory-finding-dismiss-reason"
            />
            <Button
              type="button"
              size="xs"
              disabled={submitting || reason.trim().length === 0}
              onClick={() => onDismiss(reason.trim())}
              data-testid="factory-finding-dismiss-confirm"
            >
              {t('factory.finding.dismiss', 'Dismiss')}
            </Button>
          </div>
        ) : null}
      </EventCardBody>
    </EventCard>
  );
}

export function RunFindings({ run }: { run: FactoryQueueRun }) {
  const { t } = useTranslation();
  const findings = useFactoryRunFindings(run.projectId, run.id);
  const [busyId, setBusyId] = useState<string | null>(null);
  // A run without findings shows no section.
  if (findings.length === 0) return null;
  const dismiss = async (findingId: string, reason: string) => {
    setBusyId(findingId);
    await dismissFactoryFinding(run.id, { projectId: run.projectId, findingId, reason })
      .andTee(() => toast.success(t('factory.toast.findingDismissed', 'Finding dismissed')))
      .orTee((error) => toastError(error, 'factory'));
    setBusyId(null);
  };
  return (
    <div className="flex flex-col gap-2" data-testid="factory-run-findings">
      <p className="text-muted-foreground text-xs">
        {t('factory.finding.heading', 'Reported by the implementing agent, outside its ticket')}
      </p>
      {findings.map((finding) => (
        <FindingCard
          key={finding.id}
          finding={finding}
          run={run}
          submitting={busyId === finding.id}
          onDismiss={(reason) => {
            void dismiss(finding.id, reason);
          }}
        />
      ))}
    </div>
  );
}
