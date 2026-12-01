/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: value-object
 * @domain layer: domain
 *
 * What a run's steps and roles are bound to (moved from the action provider
 * by openspec factory-role-runner, D7, so the roles need not import engine).
 */

/** Where the run's agent threads run: the enabler's runtime for the project. */
export type FactoryThreadMode = 'local' | 'worktree' | 'sandbox';

/** Everything a run's steps are bound to. */
export interface FactoryRunScope {
  runId: string;
  /** The factory's enabler: every thread and token is theirs. */
  userId: string;
  projectId: string;
  /** `owner/name`. */
  repo: string;
  mode: FactoryThreadMode;
  /** The run's issue, or null for a run without one (change flow-triggers). */
  issueNumber: number | null;
  /** The issue's title, or the trigger's name for a run without an issue. */
  issueTitle: string;
  /** The branch the agent pushes and opens the pull request from. */
  branch: string;
  /** The issue's page (the reviewer reads the issue there). */
  issueUrl?: string;
  /**
   * The branch the run starts from and merges into, as recorded when it was
   * admitted (change factory-lanes); null: the factory's "merge into" branch.
   */
  baseBranch?: string | null;
}

/** The scope of a run that has an issue: what the steps judging a change against it need. */
export type IssueRunScope = FactoryRunScope & { issueNumber: number };
