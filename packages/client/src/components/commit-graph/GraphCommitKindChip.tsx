import { GitMerge, Layers } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { GraphEntry } from '@/components/commit-graph/graph-entry';
import { GIT_STAT_CHIP_CLASS } from '@/components/git/GitStatChip';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { githubPullRequestUrl } from '@/lib/github-url';
import { keepKeysInside } from '@/lib/keep-keys-inside';
import { cn } from '@/lib/utils';

/** Squashed commits listed in the tooltip before it says how many more there are. */
const MAX_LISTED_COMMITS = 12;

/** The title a row shows: a squash merge's subject without its `(#N)` suffix. */
export function graphCommitTitle(entry: GraphEntry): string {
  return entry.squash?.title ?? entry.message;
}

/** The commit came in as a squash merge or a merge commit. */
export function hasCommitKind(entry: GraphEntry): boolean {
  return !!entry.squash || entry.parentHashes.length >= 2;
}

/**
 * How a commit came in, next to its title: the pull request a GitHub squash
 * merge came from (with how many commits it joined), or a `merge` chip for a
 * commit with two or more parents. It has no badge of its own: the row's chip
 * group (`GitStatGroup`) draws it. Only for a commit with a kind (`hasCommitKind`).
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
  if (!hasCommitKind(entry)) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={GIT_STAT_CHIP_CLASS} data-testid={`graph-commit-merge-${entry.shortHash}`}>
          <GitMerge className="icon-chip" aria-hidden />
          {t('graph.mergeCommit', 'merge')}
        </span>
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
    <span
      className={cn(GIT_STAT_CHIP_CLASS, url && 'hover:underline')}
      data-testid={`graph-commit-squash-${shortHash}`}
    >
      <Layers className="icon-chip" aria-hidden />
      <span className="font-mono">#{pullRequest}</span>
      {commits.length > 1 && (
        <span className="text-muted-foreground font-mono">· {commits.length}</span>
      )}
    </span>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {url ? (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="chip-control inline-flex shrink-0 items-center"
            data-chip-main=""
            // Open the pull request without selecting the row.
            onClick={(e) => e.stopPropagation()}
            onKeyDown={keepKeysInside}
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
