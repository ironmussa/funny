import { useEffect, useLayoutEffect, useState } from 'react';

import { IssueChip } from '@/components/IssueChip';
import { PRBadge } from '@/components/PRBadge';
import { useProjectGitHubRepoUrl } from '@/data/projects/hooks';
import { useGitHubItem } from '@/data/pull-requests/hooks';
import type { PRState } from '@/lib/git-icons';
import type { GitHubRef } from '@/lib/markdown-github-refs';
import { githubRepoOfUrl } from '@/stores/github-item-viewer-store';
import { useOptionalThreadProjectId } from '@/stores/thread-context';

/**
 * How long a reference stays on screen before GitHub is asked about it. While
 * a message streams, its last number is still being written (`#7`, `#71`,
 * `#716`) and each chunk mounts it anew, so a half-written one is never asked.
 */
const SETTLE_MS = 300;

const PR_STATE = {
  open: 'OPEN',
  closed: 'CLOSED',
  merged: 'MERGED',
} as const satisfies Record<string, PRState>;

function useSettled(): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, []);
  return settled;
}

/**
 * The chip of a GitHub reference in rendered Markdown, beside the text or link
 * as it was written. That original shows until GitHub says what the number is
 * and its state, and stays when it cannot say: a number that does not exist,
 * another repository, a thread without a project, a failed request.
 */
export function MarkdownGitHubRef({
  githubRef: { number, repo },
  showOriginal,
}: {
  githubRef: GitHubRef;
  /** Show or hide the reference as written (owned by the rendered Markdown). */
  showOriginal: (shown: boolean) => void;
}) {
  const projectId = useOptionalThreadProjectId();
  const projectRepo = githubRepoOfUrl(useProjectGitHubRepoUrl(projectId));
  const ofProject = projectRepo !== null && (repo === undefined || repo === projectRepo);
  const settled = useSettled();
  const item = useGitHubItem(ofProject ? projectId : undefined, number, settled);

  useLayoutEffect(() => {
    showOriginal(!item);
  }, [showOriginal, item]);

  if (!item) return null;
  const testId = `message-github-${item.kind}-${number}`;
  return (
    <span className="inline-flex align-middle" data-testid="message-github-ref">
      {item.kind === 'pr' ? (
        <PRBadge
          prNumber={number}
          prState={PR_STATE[item.state]}
          prUrl={item.url}
          projectId={projectId}
          data-testid={testId}
        />
      ) : (
        <IssueChip
          projectId={projectId}
          number={number}
          closed={item.state !== 'open'}
          githubUrl={item.url}
          data-testid={testId}
        />
      )}
    </span>
  );
}
