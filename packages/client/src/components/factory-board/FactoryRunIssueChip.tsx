import { IssueChip } from '@/components/IssueChip';
import { useProjectGitHubRepoUrl } from '@/data/projects/hooks';
import type { FactoryRun } from '@/lib/api/factory';
import { repoUrlOfPullRequest } from '@/lib/pull-request-url';

/**
 * The issue's GitHub address: beside its pull request when the run has one,
 * else in the project's repository; `undefined` when neither is known.
 */
export function factoryRunIssueUrl(
  prUrl: string | null,
  repoUrl: string | undefined,
  issueNumber: number,
): string | undefined {
  const repo = repoUrlOfPullRequest(prUrl) ?? repoUrl?.replace(/\/+$/, '');
  return repo ? `${repo}/issues/${issueNumber}` : undefined;
}

/**
 * An issue of the run (its own unless `number` names another one of the same
 * repository) as the one issue chip; nothing for a run without an issue.
 */
export function FactoryRunIssueChip({
  run,
  projectId,
  number: named,
  onGitHub = false,
  testId,
}: {
  run: Pick<FactoryRun, 'id' | 'issueNumber' | 'prUrl' | 'state'>;
  projectId: string;
  number?: number;
  /** Link to GitHub in a new tab: inside a confirmation, which must stay the open dialog. */
  onGitHub?: boolean;
  testId?: string;
}) {
  // Without a pull request yet, the issue's address comes from the project's remote.
  const repoUrl = useProjectGitHubRepoUrl(run.prUrl ? null : projectId);
  const number = named ?? run.issueNumber;
  if (number === null) return null;
  return (
    <IssueChip
      projectId={onGitHub ? undefined : projectId}
      number={number}
      // A merged run's pull request closes its issue; any other run leaves it open.
      closed={run.state === 'merged' && number === run.issueNumber}
      githubUrl={factoryRunIssueUrl(run.prUrl, repoUrl, number)}
      data-testid={testId ?? `factory-board-issue-${run.id}`}
    />
  );
}
