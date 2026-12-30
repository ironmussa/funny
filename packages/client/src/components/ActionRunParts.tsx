import type { ActionRun } from '@funny/shared';
import { CalendarDays, PlayCircle, Timer } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { CommitChip } from '@/components/CommitChip';
import {
  GIT_STAT_CHIP_CLASS,
  GIT_STAT_ICON_CLASS,
  GitStatBadge,
} from '@/components/git/GitStatChip';
import { GitHubExternalLink } from '@/components/GitHubExternalLink';
import { WithTooltip } from '@/components/ui/tooltip';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import {
  formatActionDuration,
  runCommitUrl,
  runDurationMs,
  runFinishedAt,
} from '@/lib/github-actions';
import { keepKeysInside } from '@/lib/keep-keys-inside';
import { shortTimeAgo } from '@/lib/thread-utils';
import { cn } from '@/lib/utils';

/**
 * Pieces of a workflow run's row in the Actions tab: the run number and commit
 * chips, and its timing at the row's right edge.
 */

/** `#run_number` of the run's workflow, a link to the run on GitHub, as the PR chip shows a PR. */
export function RunNumberBadge({ run }: { run: ActionRun }) {
  const { t } = useTranslation();
  const label = t('review.actions.runNumber', {
    workflow: run.name,
    number: run.run_number,
    defaultValue: '{{workflow}} #{{number}}',
  });
  return (
    <GitStatBadge className="shrink-0">
      <WithTooltip label={label}>
        <a
          href={run.html_url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={keepKeysInside}
          aria-label={label}
          className={cn(GIT_STAT_CHIP_CLASS, 'chip-control hover:underline')}
          data-chip-main=""
          data-testid={`actions-run-number-${run.id}`}
        >
          <PlayCircle className={GIT_STAT_ICON_CLASS} aria-hidden="true" />
          <span className="font-mono">#{run.run_number}</span>
        </a>
      </WithTooltip>
      <GitHubExternalLink url={run.html_url} iconClassName={GIT_STAT_ICON_CLASS} />
    </GitStatBadge>
  );
}

/** The run's commit as a chip: the short hash, a link to the commit on GitHub. */
export function RunCommitBadge({ run }: { run: ActionRun }) {
  if (!run.head_sha) return null;
  return (
    <CommitChip
      sha={run.head_sha}
      url={runCommitUrl(run)}
      data-testid={`actions-run-commit-${run.id}`}
    />
  );
}

/**
 * The row's right edge, as on GitHub: when the run finished (when it started,
 * while it runs) and how long it took (so far).
 */
export function RunTiming({ run }: { run: ActionRun }) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  const duration = runDurationMs(run, now);
  const finished = runFinishedAt(run);
  const at = finished ?? run.run_started_at ?? run.created_at;
  const atLabel = finished
    ? t('review.actions.finishedAt', 'Finished')
    : t('review.actions.startedAt', 'Started');
  return (
    <span className="flex flex-col items-end gap-0.5" data-testid={`actions-run-timing-${run.id}`}>
      <WithTooltip label={`${atLabel} ${new Date(at).toLocaleString()}`}>
        <span className="flex items-center gap-1">
          <CalendarDays className="icon-xs" aria-hidden="true" />
          {shortTimeAgo(at, now)}
        </span>
      </WithTooltip>
      {duration !== null ? (
        <WithTooltip label={t('review.actions.duration', 'Run time')}>
          <span className="flex items-center gap-1">
            <Timer className="icon-xs" aria-hidden="true" />
            {formatActionDuration(duration)}
          </span>
        </WithTooltip>
      ) : null}
    </span>
  );
}
