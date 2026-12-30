import type { CICheck } from '@funny/shared';
import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { CheckIcon } from '@/components/PRSummaryCard';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { WithTooltip } from '@/components/ui/tooltip';
import { checkOutcomeText } from '@/lib/check-outcome';
import { cn } from '@/lib/utils';

/** The logo of the app that runs the check, or its initial without one. */
function CheckAppLogo({ name, url }: { name: string; url: string | null | undefined }) {
  return (
    <WithTooltip label={name}>
      <span className="flex shrink-0">
        <Avatar size="xs">
          {url ? <AvatarImage src={url} alt={name} /> : null}
          <AvatarFallback name={name} textSize="micro">
            {name.charAt(0).toUpperCase()}
          </AvatarFallback>
        </Avatar>
      </span>
    </WithTooltip>
  );
}

/** `CI / lint (pull_request)`, as GitHub names a workflow's job; another app's check by its name. */
function checkLabel({ name, workflow_name: workflow, event }: CICheck): string {
  const label = workflow ? `${workflow} / ${name}` : name;
  return event ? `${label} (${event})` : label;
}

/** One check of a pull request: its state, the logo of the app that runs it, its name, outcome with time, and link. The caller pads the sides. */
export function CICheckRow({ check, className }: { check: CICheck; className?: string }) {
  return (
    <div
      className={cn('flex items-center gap-2 py-1 text-xs', className)}
      data-testid={`ci-check-${check.id}`}
    >
      <CheckIcon check={check} />
      {check.app_name ? <CheckAppLogo name={check.app_name} url={check.app_logo_url} /> : null}
      <span className="truncate">{checkLabel(check)}</span>
      <CICheckOutcome check={check} />
      <div className="min-w-0 flex-1" />
      {check.html_url && (
        <a
          href={check.html_url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Open ${check.name} check details`}
          className="text-muted-foreground hover:text-foreground shrink-0"
          data-testid={`ci-check-link-${check.id}`}
        >
          <ExternalLink className="size-3" />
        </a>
      )}
    </div>
  );
}

/** The check's outcome and time, then the summary its app gave, if any. */
function CICheckOutcome({ check }: { check: CICheck }) {
  const { t } = useTranslation();
  return (
    <>
      <span
        className="text-muted-foreground shrink-0 tabular-nums"
        data-testid={`ci-check-time-${check.id}`}
      >
        {checkOutcomeText(check, t)}
      </span>
      {check.title ? (
        <span className="text-muted-foreground truncate">&mdash; {check.title}</span>
      ) : null}
    </>
  );
}
