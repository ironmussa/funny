import { GitMerge, Layers } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { GraphEntry } from '@/components/commit-graph/graph-entry';
import { LabelBadge } from '@/components/ui/label-badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { githubPullRequestUrl } from '@/lib/github-url';

/** Squashed commits listed in the tooltip before it says how many more there are. */
const MAX_LISTED_COMMITS = 12;

/** The title a row shows: a squash merge's subject without its `(#N)` suffix. */
export function graphCommitTitle(entry: GraphEntry): string {
  return entry.squash?.title ?? entry.message;
}

/**
 * How a commit came in, next to its title: the pull request a GitHub squash
 * merge came from (with how many commits it joined), or a `merge` chip for a
 * commit with two or more parents. A plain commit shows nothing. Both are
 * outlined on a light theme: they repeat on most rows, and a colored fill would
 * compete with the branch chips.
 */
export function GraphCommitKindChip({
  entry,
  githubBrowseBaseUrl,
}: {
  entry: GraphEntry;
  githubBrowseBaseUrl: string | null;
}) {
  const { t } = useTranslation();
  if (entry.squash) {
    return (
      <SquashChip
        shortHash={entry.shortHash}
        squash={entry.squash}
        githubBrowseBaseUrl={githubBrowseBaseUrl}
      />
    );
  }
  if (entry.parentHashes.length < 2) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <LabelBadge
          tone="neutral"
          grayOnLight
          className="shrink-0"
          data-testid={`graph-commit-merge-${entry.shortHash}`}
        >
          <GitMerge className="icon-chip" aria-hidden />
          {t('graph.mergeCommit', 'merge')}
        </LabelBadge>
      </TooltipTrigger>
      <TooltipContent side="top">
        {t('graph.mergeCommitTooltip', 'Merge commit of {{count}} parents', {
          count: entry.parentHashes.length,
        })}
      </TooltipContent>
    </Tooltip>
  );
}

function SquashChip({
  shortHash,
  squash,
  githubBrowseBaseUrl,
}: {
  shortHash: string;
  squash: NonNullable<GraphEntry['squash']>;
  githubBrowseBaseUrl: string | null;
}) {
  const { t } = useTranslation();
  const { pullRequest, commits } = squash;
  const url = githubBrowseBaseUrl ? githubPullRequestUrl(githubBrowseBaseUrl, pullRequest) : null;
  const listed = commits.slice(0, MAX_LISTED_COMMITS);
  const chip = (
    <LabelBadge
      tone="info"
      grayOnLight
      interactive={!!url}
      className="shrink-0"
      data-testid={`graph-commit-squash-${shortHash}`}
    >
      <Layers className="icon-chip" aria-hidden />#{pullRequest}
      {commits.length > 1 && <span className="opacity-70">· {commits.length}</span>}
    </LabelBadge>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {url ? (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="shrink-0"
            // Open the pull request without selecting the row.
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            data-testid={`graph-commit-squash-link-${shortHash}`}
          >
            {chip}
          </a>
        ) : (
          chip
        )}
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-sm">
        <div className="font-medium">
          {commits.length > 1
            ? t('graph.squashOfCommits', 'Squash of {{count}} commits (#{{number}})', {
                count: commits.length,
                number: pullRequest,
              })
            : t('graph.squashOfPullRequest', 'Squash merge of #{{number}}', {
                number: pullRequest,
              })}
        </div>
        {listed.length > 0 && (
          <ul className="mt-1 space-y-0.5">
            {listed.map((subject, index) => (
              // Subjects can repeat, and the list never reorders.
              <li key={`${index}-${subject}`} className="truncate">
                • {subject}
              </li>
            ))}
          </ul>
        )}
        {commits.length > listed.length && (
          <div className="text-muted-foreground mt-0.5">
            {t('graph.squashMoreCommits', '…and {{count}} more', {
              count: commits.length - listed.length,
            })}
          </div>
        )}
      </TooltipContent>
    </Tooltip>
  );
}
