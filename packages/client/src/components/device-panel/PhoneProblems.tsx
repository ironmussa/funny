import type { PhoneProblem } from '@funny/shared/phone-connect';
import { TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/utils';

/** What to do about a phone's problem; over Wi-Fi there is no cable to plug again. */
function problemKey({ problem, transport }: PhoneProblem): string {
  if (problem === 'unauthorized' || problem === 'offline') {
    return `devicePanel.phone.problem.${problem}.${transport}`;
  }
  return `devicePanel.phone.problem.${problem}`;
}

/** The phones that are detected and cannot be used, each with how to fix it. */
export function PhoneProblems({
  problems,
  inset = false,
}: {
  problems: readonly PhoneProblem[];
  /** A section of the panel, with its padding and the rule below it. */
  inset?: boolean;
}) {
  const { t } = useTranslation();
  if (problems.length === 0) return null;
  return (
    <ul
      className={cn(
        'flex shrink-0 flex-col gap-1.5',
        inset && 'border-border max-h-40 overflow-y-auto border-b px-2 py-1.5',
      )}
      data-testid="device-phone-problems"
    >
      {problems.map((phone) => (
        <li
          key={phone.serial}
          className="flex min-w-0 items-start gap-2 text-xs"
          data-testid={`device-phone-problem-${phone.serial}`}
        >
          <TriangleAlert className="icon-xs text-status-warning mt-0.5 shrink-0" />
          <div className="min-w-0">
            <span className="block truncate font-mono">{phone.serial}</span>
            <span className="text-muted-foreground">{t(problemKey(phone))}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}
