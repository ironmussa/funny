/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: value-object
 * @domain layer: domain
 *
 * Why a member's control over a run was refused (moved from run control by
 * openspec factory-role-runner, D7, so the spec controls need not import engine).
 */

/** A worktree the cleanup left in place because removing it would lose work. */
export interface KeptWorktree {
  threadId: string;
  worktreePath: string;
  dirtyFileCount: number;
  unpushedCommitCount: number;
}

export type FactoryRunControlError =
  | {
      /** `github`: GitHub refused or could not be reached; nothing of the run changed. */
      kind: 'not-found' | 'conflict' | 'storage' | 'github';
      message: string;
    }
  | {
      /**
       * A retry refused because the run's earlier worktrees hold uncommitted
       * changes or unpushed commits. The member may retry again discarding
       * them (`discardUnsaved`); nothing of the run changed.
       */
      kind: 'unsaved-work';
      message: string;
      worktrees: KeptWorktree[];
    };
