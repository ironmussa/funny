import type { AutomationRun } from '@funny/shared';
import type { AutomationIssueAnswer } from '@funny/shared/contracts/automations';
import { CircleDot, X } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { FindingFacts } from '@/components/automation-settings/FindingText';
import { LabelBadge } from '@/components/ui/label-badge';
import { useThreadAutomationRun } from '@/data/automations/hooks';
import { readFinding } from '@/lib/automation-finding';
import { useOptionalThreadId, useOptionalThreadProjectId } from '@/stores/thread-context';

import { AnswerCardRow } from './AnswerCardRow';
import { EventCard, EventCardBar, EventCardEnd, EventCardTitle } from './EventCard';
import { MarkdownGitHubRef } from './MarkdownGitHubRef';
import { OpenedIssueActions, SendAllIssues } from './OpenedIssueActions';

type ProposedIssue = AutomationIssueAnswer['issues'][number];

/** The issue opened for a proposal: its chip, or a plain link until GitHub says its state. */
function OpenedIssue({ number, url }: { number: number; url: string }) {
  const [plain, setPlain] = useState(true);
  return (
    <span className="shrink-0">
      {plain && (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="text-link hover:underline"
          data-testid={`issue-answer-link-${number}`}
        >
          #{number}
        </a>
      )}
      <MarkdownGitHubRef githubRef={{ number }} showOriginal={setPlain} />
    </span>
  );
}

function ProposedIssueRow({
  issue,
  index,
  run,
  renderBody,
}: {
  issue: ProposedIssue;
  index: number;
  run: AutomationRun | undefined;
  renderBody: (body: string) => ReactNode;
}) {
  const { t } = useTranslation();
  const opened = run?.issues?.find(({ findingIds }) =>
    // A server from before this field sends none.
    findingIds?.some((id) => issue.findings.includes(id)),
  );
  const projectId = useOptionalThreadProjectId();
  const ended = run?.status === 'failed' || (run?.status === 'completed' && !run.issues);
  return (
    <AnswerCardRow
      title={<span className="text-foreground min-w-0 break-words">{issue.title}</span>}
      aside={
        opened ? (
          <OpenedIssue number={opened.number} url={opened.url} />
        ) : (
          ended && (
            <span className="text-muted-foreground shrink-0">
              {t('automationIssues.notOpened')}
            </span>
          )
        )
      }
      actions={
        opened &&
        run?.threadId &&
        projectId && (
          <OpenedIssueActions
            threadId={run.threadId}
            projectId={projectId}
            issue={{ number: opened.number, url: opened.url, title: issue.title }}
          />
        )
      }
      testId={`issue-answer-toggle-${index}`}
    >
      {renderBody(issue.body)}
    </AnswerCardRow>
  );
}

/** A finding the agent dismissed, as a proposal's row: what was measured and why, when opened. */
function DismissedFindingRow({
  content,
  reason,
  index,
  renderBody,
}: {
  content: string;
  reason: string;
  index: number;
  renderBody: (body: string) => ReactNode;
}) {
  const { t } = useTranslation();
  const { title, facts, lists } = useMemo(() => readFinding(content), [content]);
  return (
    <AnswerCardRow
      title={<span className="text-foreground min-w-0 font-mono break-words">{title}</span>}
      aside={
        <LabelBadge tone="neutral" className="shrink-0">
          {t('automationIssues.dismissedOne')}
        </LabelBadge>
      }
      testId={`issue-answer-dismissed-${index}`}
    >
      <div className="space-y-2 break-words">
        {renderBody(reason)}
        <FindingFacts facts={facts} lists={lists} />
      </div>
    </AnswerCardRow>
  );
}

/**
 * The json block an automation's agent ends with, as what it says: the issues
 * it proposed, each with the one funny opened for it, and the findings it
 * dismissed with why.
 */
export function IssueAnswerCard({
  answer: { issues, dismissed },
  renderBody,
}: {
  answer: AutomationIssueAnswer;
  /** Renders an issue's Markdown (passed in: the Markdown renderer renders this card). */
  renderBody: (body: string) => ReactNode;
}) {
  const { t } = useTranslation();
  const run = useThreadAutomationRun(useOptionalThreadId());
  const projectId = useOptionalThreadProjectId();
  const openedNumbers = [...new Set(run?.issues?.map(({ number }) => number))];
  // Its proposals did not become issues.
  const failed = run?.status === 'failed' && issues.length > 0;
  const contentOf = (id: string) => run?.dismissed?.find((known) => known.id === id)?.finding ?? id;
  return (
    <EventCard
      tone={failed ? 'error' : 'default'}
      padding="none"
      className="my-2 first:mt-0 last:mb-0"
      data-testid="issue-answer-card"
    >
      <EventCardBar>
        {failed ? (
          <X className="icon-sm text-status-error shrink-0" aria-hidden />
        ) : (
          <CircleDot className="icon-sm text-muted-foreground shrink-0" aria-hidden />
        )}
        <EventCardTitle>{t('automationIssues.proposed', { count: issues.length })}</EventCardTitle>
        {projectId && openedNumbers.length > 1 && (
          <EventCardEnd>
            <SendAllIssues projectId={projectId} issueNumbers={openedNumbers} />
          </EventCardEnd>
        )}
      </EventCardBar>
      {issues.map((issue, index) => (
        <ProposedIssueRow
          key={issue.findings[0]}
          issue={issue}
          index={index}
          run={run}
          renderBody={renderBody}
        />
      ))}
      {dismissed.map(({ finding, reason }, index) => (
        <DismissedFindingRow
          key={finding}
          content={contentOf(finding)}
          reason={reason}
          index={index}
          renderBody={renderBody}
        />
      ))}
    </EventCard>
  );
}
