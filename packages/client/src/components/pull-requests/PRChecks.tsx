import type { PRDetail } from '@funny/shared';
import type { TFunction } from 'i18next';
import { CheckCircle2, ChevronRight, CircleDashed, XCircle } from 'lucide-react';
import { type ReactNode, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { CICheckRow } from '@/components/CICheckRow';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { sortChecks } from '@/lib/ci-checks';
import { cn } from '@/lib/utils';

import { prCiSummary, type PRCiSummary } from './pr-ci-summary';

const STATE_ICON: Record<PRCiSummary['state'], ReactNode> = {
  failed: <XCircle className="text-status-error icon-base shrink-0" aria-hidden="true" />,
  running: <CircleDashed className="text-status-pending icon-base shrink-0" aria-hidden="true" />,
  passed: <CheckCircle2 className="text-status-success icon-base shrink-0" aria-hidden="true" />,
};

function headline(t: TFunction, summary: PRCiSummary): string {
  if (summary.failed > 0) return t('review.pullRequests.ci.someFailed', 'Some checks failed');
  if (summary.state === 'running')
    return t('review.pullRequests.ci.notCompleted', "Some checks haven't completed yet");
  return t('review.pullRequests.ci.allPassed', 'All checks have passed');
}

interface CountPart {
  key: string;
  count: number;
  text: string;
  /** The part's color in the bar. */
  bar: string;
}

/** The checks by outcome, in the bar's order; outcomes with no check are left out. */
function countParts(t: TFunction, summary: PRCiSummary): CountPart[] {
  const { failed, running, queued, skipped, neutral } = summary;
  const successful = summary.passed - skipped - neutral;
  return [
    {
      key: 'successful',
      count: successful,
      text: t('review.pullRequests.ci.successful', '{{count}} successful', { count: successful }),
      bar: 'bg-status-success',
    },
    {
      key: 'failed',
      count: failed,
      text: t('review.pullRequests.ci.failed', '{{count}} failed', { count: failed }),
      bar: 'bg-status-error',
    },
    {
      key: 'skipped',
      count: skipped,
      text: t('review.pullRequests.ci.skipped', '{{count}} skipped', { count: skipped }),
      bar: 'bg-muted-foreground',
    },
    {
      key: 'neutral',
      count: neutral,
      text: t('review.pullRequests.ci.neutral', '{{count}} neutral', { count: neutral }),
      bar: 'bg-muted-foreground/60',
    },
    {
      key: 'running',
      count: running,
      text: t('review.pullRequests.ci.inProgress', '{{count}} in progress', { count: running }),
      bar: 'bg-status-pending',
    },
    {
      key: 'queued',
      count: queued,
      text: t('review.pullRequests.ci.queued', '{{count}} queued', { count: queued }),
      bar: 'bg-status-pending/50',
    },
  ].filter((part) => part.count > 0);
}

/**
 * The CI of a pull request's head commit in one row, as GitHub's merge box
 * says it: what it amounts to, how many checks per outcome, and a bar of them.
 * Nothing while the pull request reports no checks.
 */
export function PRChecksBar({
  detail,
  onOpen,
  'data-testid': testId,
}: {
  detail: PRDetail | undefined;
  /** Shows the list of checks. */
  onOpen: () => void;
  'data-testid': string;
}) {
  const { t } = useTranslation();
  const summary = useMemo(() => (detail ? prCiSummary(detail) : null), [detail]);
  if (!summary) return null;
  const parts = countParts(t, summary);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="border-border hover:bg-accent/50 flex w-full shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2 text-left text-xs"
      data-testid={testId}
      data-ci-state={summary.state}
    >
      <span className="flex items-center gap-2 font-medium">
        {STATE_ICON[summary.state]}
        {headline(t, summary)}
      </span>
      <span className="text-muted-foreground" data-testid={`${testId}-counts`}>
        {parts.map((part) => part.text).join(', ')}
      </span>
      <span
        className="bg-muted ml-auto flex h-1.5 w-48 shrink-0 gap-px overflow-hidden rounded-full"
        aria-hidden="true"
      >
        {parts.map((part) => (
          <span
            key={part.key}
            className={cn('h-full grow-[var(--checks)] basis-0', part.bar)}
            style={{ '--checks': part.count }}
            data-testid={`${testId}-segment-${part.key}`}
          />
        ))}
      </span>
      <ChevronRight className="icon-sm text-muted-foreground shrink-0" aria-hidden="true" />
    </button>
  );
}

/** Every check of the pull request's head commit, the failed ones first. */
export function PRChecksList({
  detail,
  loading,
}: {
  detail: PRDetail | undefined;
  loading: boolean;
}) {
  const { t } = useTranslation();
  const checks = useMemo(() => (detail ? sortChecks(detail.checks) : []), [detail]);
  if (!detail && loading) {
    return (
      <LoadingState
        testId="pr-checks-loading"
        label={t('review.ci.loading', 'Loading CI status…')}
      />
    );
  }
  if (checks.length === 0) {
    return <EmptyState title={t('review.ci.noChecks', 'No CI checks reported for this PR')} />;
  }
  return (
    <ScrollArea className="h-full">
      <div className="flex flex-col py-2" data-testid="pr-checks-list">
        {checks.map((check) => (
          <CICheckRow key={check.id} check={check} className="px-4" />
        ))}
      </div>
    </ScrollArea>
  );
}
