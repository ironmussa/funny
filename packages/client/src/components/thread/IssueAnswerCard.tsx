import type { AutomationRun } from '@funny/shared';
import type { AutomationIssueAnswer } from '@funny/shared/contracts/automations';
import { ChevronRight, CircleDot } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useThreadAutomationRun } from '@/data/automations/hooks';
import { cn } from '@/lib/utils';
import { useOptionalThreadId } from '@/stores/thread-context';

import { EVENT_CARD_TOGGLE, EventCard, EventCardBar } from './EventCard';
import { MarkdownGitHubRef } from './MarkdownGitHubRef';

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

function CollapsibleRow({
  title,
  aside,
  testId,
  children,
}: {
  title: ReactNode;
  aside?: ReactNode;
  testId: string;
  children: ReactNode;
}) {
  return (
    <Collapsible>
      <div className="border-border/50 flex items-center gap-2 border-t pr-3">
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className={cn(EVENT_CARD_TOGGLE, 'group min-w-0 flex-1')}
            data-testid={testId}
          >
            <ChevronRight className="icon-xs text-muted-foreground shrink-0 transition-transform group-data-[state=open]:rotate-90" />
            {title}
          </button>
        </CollapsibleTrigger>
        {aside}
      </div>
      <CollapsibleContent>
        <div className="px-3 pb-3 pl-8">{children}</div>
      </CollapsibleContent>
    </Collapsible>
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
  const ended = run?.status === 'failed' || (run?.status === 'completed' && !run.issues);
  return (
    <CollapsibleRow
      title={<span className="text-foreground min-w-0 text-sm break-words">{issue.title}</span>}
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
      testId={`issue-answer-toggle-${index}`}
    >
      {renderBody(issue.body)}
    </CollapsibleRow>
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
  const contentOf = (id: string) => run?.dismissed?.find((known) => known.id === id)?.finding ?? id;
  return (
    <EventCard padding="none" className="my-2" data-testid="issue-answer-card">
      <EventCardBar>
        <CircleDot className="icon-sm text-muted-foreground shrink-0" aria-hidden />
        <span className="text-foreground font-medium">
          {t('automationIssues.proposed', { count: issues.length })}
        </span>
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
      {dismissed.length > 0 && (
        <CollapsibleRow
          title={
            <span className="text-muted-foreground">
              {t('automationIssues.dismissed', { count: dismissed.length })}
            </span>
          }
          testId="issue-answer-dismissed"
        >
          <ul className="space-y-2">
            {dismissed.map(({ finding, reason }) => (
              <li key={finding} className="break-words">
                <span className="font-mono">{contentOf(finding)}</span>
                <p className="text-muted-foreground">{reason}</p>
              </li>
            ))}
          </ul>
        </CollapsibleRow>
      )}
    </EventCard>
  );
}
