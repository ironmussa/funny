import type { FactoryReviewFinding } from '@funny/shared/contracts/factory';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { LabelBadge } from '@/components/ui/label-badge';
import { FINDING_SEVERITY_TONE } from '@/lib/factory-run-labels';

import { AnswerCardRow } from './AnswerCardRow';

/** A file path as inline code, which the Markdown renderer makes a link that opens it. */
export const pathCode = (path: string, line?: number) => `\`${path}${line ? `:${line}` : ''}\``;

/** One finding of a review, in the card of the agent's answer. */
export function ReviewFindingRow({
  finding,
  index,
  renderBody,
}: {
  finding: FactoryReviewFinding;
  index: number;
  renderBody: (body: string) => ReactNode;
}) {
  const { t } = useTranslation();
  const { severity, title, detail, path, line, axis, rule } = finding;
  return (
    <AnswerCardRow
      title={
        <>
          <LabelBadge tone={FINDING_SEVERITY_TONE[severity]}>{severity}</LabelBadge>
          <span className="text-foreground min-w-0 break-words">{title}</span>
        </>
      }
      aside={
        axis && (
          <span className="text-muted-foreground shrink-0">{t(`reviewAnswer.axis.${axis}`)}</span>
        )
      }
      testId={`review-answer-finding-${index}`}
    >
      {(path || detail || rule) && (
        <div className="space-y-2">
          {path && renderBody(pathCode(path, line))}
          {detail && renderBody(detail)}
          {rule && <div className="text-muted-foreground break-words">{rule}</div>}
        </div>
      )}
    </AnswerCardRow>
  );
}
