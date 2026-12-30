import { GitCommitHorizontal } from 'lucide-react';

import { CommitHash } from '@/components/CommitHash';
import {
  GIT_STAT_CHIP_CLASS,
  GIT_STAT_ICON_CLASS,
  GitStatBadge,
} from '@/components/git/GitStatChip';
import { GitHubExternalLink } from '@/components/GitHubExternalLink';
import { keepKeysInside } from '@/lib/keep-keys-inside';
import { cn } from '@/lib/utils';

/**
 * A commit as a chip, beside the PR and issue ones: the short hash (the whole
 * one in its tooltip), a link to the commit on GitHub when its URL is known.
 */
export function CommitChip({
  sha,
  url,
  className,
  'data-testid': testId,
}: {
  sha: string;
  url?: string | null;
  className?: string;
  'data-testid'?: string;
}) {
  const body = (
    <>
      <GitCommitHorizontal className={GIT_STAT_ICON_CLASS} aria-hidden="true" />
      <CommitHash hash={sha} />
    </>
  );
  return (
    <GitStatBadge className={cn('shrink-0', className)}>
      {url ? (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={keepKeysInside}
          className={cn(GIT_STAT_CHIP_CLASS, 'chip-control hover:underline')}
          data-chip-main=""
          data-testid={testId}
        >
          {body}
        </a>
      ) : (
        <span className={GIT_STAT_CHIP_CLASS} data-testid={testId}>
          {body}
        </span>
      )}
      {url ? <GitHubExternalLink url={url} iconClassName={GIT_STAT_ICON_CLASS} /> : null}
    </GitStatBadge>
  );
}
