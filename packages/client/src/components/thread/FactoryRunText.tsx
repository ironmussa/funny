import { CommitChip } from '@/components/CommitChip';
import { FactoryRunIssueChip } from '@/components/factory-board/FactoryRunIssueChip';
import { PRBadge } from '@/components/PRBadge';
import { RefText, type TextRef } from '@/components/RefText';
import type { FactoryRun } from '@/lib/api/factory';
import type { PRState } from '@/lib/git-icons';
import { commitUrlOfPullRequest } from '@/lib/pull-request-url';

type PullRequestRef = { number: number; url: string; state: PRState };
const NO_PULL_REQUESTS: readonly PullRequestRef[] = [];
const NO_COMMITS: readonly string[] = [];

/**
 * A sentence about a factory run, with its issue, and the pull requests and
 * commits it names, as the chips funny shows them with everywhere.
 */
export function FactoryRunText({
  text,
  run,
  projectId,
  pullRequests = NO_PULL_REQUESTS,
  commits = NO_COMMITS,
  onGitHub = false,
}: {
  text: string;
  run: Pick<FactoryRun, 'id' | 'issueNumber' | 'prUrl' | 'state'>;
  projectId: string;
  pullRequests?: readonly PullRequestRef[];
  commits?: readonly string[];
  /** Link to GitHub in a new tab: inside a confirmation, which must stay the open dialog. */
  onGitHub?: boolean;
}) {
  const refs: TextRef[] = [
    ...(run.issueNumber === null
      ? []
      : [
          {
            text: `#${run.issueNumber}`,
            chip: (
              <FactoryRunIssueChip
                run={run}
                projectId={projectId}
                onGitHub={onGitHub}
                testId={`factory-run-text-issue-${run.id}`}
              />
            ),
          },
        ]),
    ...pullRequests.map(({ number, url, state }) => ({
      text: `#${number}`,
      chip: (
        <PRBadge
          prNumber={number}
          prUrl={url}
          prState={state}
          projectId={onGitHub ? undefined : projectId}
          data-testid={`factory-run-text-pr-${number}`}
        />
      ),
    })),
    ...commits.map((sha) => ({
      text: sha.slice(0, 7),
      chip: <CommitChip sha={sha} url={commitUrlOfPullRequest(run.prUrl, sha)} />,
    })),
  ];
  return <RefText text={text} refs={refs} />;
}
