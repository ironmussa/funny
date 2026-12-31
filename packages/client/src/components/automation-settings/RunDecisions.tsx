import type { AutomationRun } from '@funny/shared';
import { useTranslation } from 'react-i18next';

import { MessageContent } from '@/components/thread/MessageContent';

import { FindingText } from './FindingText';

/** What became of a run's findings: links to its issues, and the dismissed ones with why. */
export function RunDecisions({ run }: { run: AutomationRun }) {
  const { t } = useTranslation();
  const { issues = [], dismissed = [] } = run;
  if (issues.length === 0 && dismissed.length === 0) return null;
  return (
    <div className="space-y-1 pl-3.5" data-testid={`automation-run-decisions-${run.id}`}>
      {issues.length > 0 && (
        <p className="flex flex-wrap gap-x-2">
          <span className="text-muted-foreground">{t('automationIssues.opened')}</span>
          {issues.map(({ number, url, findings }) => (
            <a
              key={number}
              href={url}
              target="_blank"
              rel="noreferrer"
              className="text-link hover:underline"
              data-testid={`automation-run-issue-${number}`}
            >
              #{number} ({t('automationCheck.found', { count: findings })})
            </a>
          ))}
        </p>
      )}
      {dismissed.length > 0 && (
        <details data-testid={`automation-run-dismissed-${run.id}`}>
          <summary className="text-muted-foreground cursor-pointer">
            {t('automationIssues.dismissed', { count: dismissed.length })}
          </summary>
          <ul className="space-y-3 pt-1">
            {dismissed.map(({ finding, reason }) => (
              <li key={finding} className="break-words">
                <FindingText content={finding} />
                <MessageContent content={reason} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
