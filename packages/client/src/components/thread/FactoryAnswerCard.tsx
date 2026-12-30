import { ClipboardCheck, MessageCircleQuestion } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { LabelBadge } from '@/components/ui/label-badge';
import { factoryAnswerView, type AnswerSection, type FactoryAnswer } from '@/lib/factory-answers';
import { findingsBySeverity } from '@/lib/factory-run-labels';

import { AnswerCardRow } from './AnswerCardRow';
import { EventCard, EventCardBar, EventCardBody, EventCardTitle } from './EventCard';
import { ReviewFindingRow } from './ReviewFindingRow';

/** The sections of an agent's answer, as rows of the card that shows it. */
export function AnswerSections({
  sections,
  renderBody,
}: {
  sections: readonly AnswerSection[];
  renderBody: (body: string) => ReactNode;
}) {
  return sections.map(({ id, title, chip, count, body, open }) => (
    <AnswerCardRow
      key={id}
      title={
        <>
          {chip && <LabelBadge tone="neutral">{chip}</LabelBadge>}
          <span className="text-foreground min-w-0 break-words">{title}</span>
          {count !== undefined && <span className="text-muted-foreground">{count}</span>}
        </>
      }
      testId={`factory-answer-section-${id}`}
      defaultOpen={open}
    >
      {body && renderBody(body)}
    </AnswerCardRow>
  ));
}

/**
 * The json block a read-only factory agent ends with (triage, spec writer,
 * sentinel, comment triage, a lane's analysis, a scorer), as what it says.
 * A reviewer's has its own card (`ReviewAnswerCard`).
 */
export function FactoryAnswerCard({
  answer,
  aside,
  className = 'my-2 first:mt-0 last:mb-0',
  renderBody,
}: {
  answer: FactoryAnswer;
  /** At the end of the title bar: the run's detail links the agent's thread. */
  aside?: ReactNode;
  className?: string;
  /** Renders Markdown (passed in: the Markdown renderer renders this card). */
  renderBody: (body: string) => ReactNode;
}) {
  const { t } = useTranslation();
  const view = factoryAnswerView(t, answer);
  return (
    <EventCard padding="none" className={className} data-testid={`factory-answer-${answer.role}`}>
      <EventCardBar>
        {view.tone === 'attention' ? (
          <MessageCircleQuestion className="icon-sm text-status-warning shrink-0" aria-hidden />
        ) : (
          <ClipboardCheck className="icon-sm text-muted-foreground shrink-0" aria-hidden />
        )}
        <EventCardTitle className="min-w-0 break-words">{view.title}</EventCardTitle>
        {view.chips.map((chip) => (
          <LabelBadge key={chip} tone="neutral">
            {chip}
          </LabelBadge>
        ))}
        {aside && <div className="ml-auto flex shrink-0 items-center gap-1.5">{aside}</div>}
      </EventCardBar>
      {view.body && <EventCardBody>{renderBody(view.body)}</EventCardBody>}
      <AnswerSections sections={view.sections} renderBody={renderBody} />
      {findingsBySeverity(view.findings).map((finding, index) => (
        <ReviewFindingRow
          key={`${finding.title}-${finding.path}-${finding.line}`}
          finding={finding}
          index={index}
          renderBody={renderBody}
        />
      ))}
    </EventCard>
  );
}
