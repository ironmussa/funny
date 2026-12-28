/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 * @domain emits: git:staged, git:unstaged, git:reverted, git:committed, git:pushed, git:pulled, git:merged, git:stashed, git:stash-popped, git:stash-dropped, git:reset-soft, git:checkout, git:revert, git:reset-hard
 * @domain depends: GitCore, ThreadEventBus, ProfileService, WSBroker
 */

import {
  stageFiles as gitStage,
  unstageFiles as gitUnstage,
  revertFiles as gitRevert,
  commit as gitCommit,
  push as gitPush,
  pushBranch as gitPushBranch,
  pull as gitPull,
  mergeBranch as gitMerge,
  getCurrentBranch,
  stash as gitStash,
  stashFiles as gitStashFiles,
  stashPop as gitStashPop,
  stashDrop as gitStashDrop,
  resetSoft as gitResetSoft,
  createPR as gitCreatePR,
  git,
  gitRead,
  invalidateCheckout,
  sanitizePath,
  type GitIdentityOptions,
  type PullStrategy,
} from '@funny/core/git';
import type { DomainError } from '@funny/shared/errors';
import { badRequest, internal, notFound } from '@funny/shared/errors';
import { type Result, ResultAsync, err, errAsync, ok } from 'neverthrow';

import { log } from '../lib/logger.js';
import { recordCheckoutSwitch } from './checkout-activity.js';
import { invalidatePRInfo } from './pr-info-cache.js';
import { getServices } from './service-registry.js';
import { threadEventBus } from './thread-event-bus.js';
import * as tm from './thread-manager.js';
import { cleanupWorkspace } from './workspace-cleanup.js';
import { wsBroker } from './ws-broker.js';

// ── Helpers ─────────────────────────────────────────────────────

/**
 * Resolve per-user git identity from the user's profile.
 */
export async function resolveIdentity(
  userId: string,
  projectId?: string,
): Promise<GitIdentityOptions | undefined> {
  const author = (await getServices().profile.getGitIdentity(userId)) ?? undefined;
  const githubToken =
    (await getServices().profile.getGithubToken(userId, projectId || undefined)) ?? undefined;
  if (!author && !githubToken) return undefined;
  return { author, githubToken };
}

/**
 * Identity for a thread's git operation — uses the project's own GitHub token if set.
 * An operation on a project's folder passes `projectId`: it has no thread to look up.
 */
export async function resolveThreadIdentity(
  userId: string,
  threadId: string,
  projectId?: string,
): Promise<GitIdentityOptions | undefined> {
  return resolveIdentity(userId, projectId ?? (await getProjectId(threadId)));
}

/** Validate that all file paths stay within the working directory. */
export function validateFilePaths(cwd: string, paths: string[]): Result<void, DomainError> {
  for (const p of paths) {
    const result = sanitizePath(cwd, p);
    if (result.isErr()) return err(badRequest(`Invalid path: ${p}`));
  }
  return ok(undefined);
}

async function getProjectId(threadId: string): Promise<string> {
  return (await tm.getThread(threadId))?.projectId ?? '';
}

// ── Thread-scoped git operations ────────────────────────────────

export function stage(
  threadId: string,
  userId: string,
  cwd: string,
  paths: string[],
  workflowId?: string,
): ResultAsync<void, DomainError> {
  return gitStage(cwd, paths).map(async () => {
    threadEventBus.emit('git:staged', {
      threadId,
      userId,
      projectId: await getProjectId(threadId),
      paths,
      cwd,
      workflowId,
    });
    invalidateCheckout(cwd);
  });
}

export function unstage(
  threadId: string,
  userId: string,
  cwd: string,
  paths: string[],
  workflowId?: string,
): ResultAsync<void, DomainError> {
  return gitUnstage(cwd, paths).map(async () => {
    threadEventBus.emit('git:unstaged', {
      threadId,
      userId,
      projectId: await getProjectId(threadId),
      paths,
      cwd,
      workflowId,
    });
    invalidateCheckout(cwd);
  });
}

export function revert(
  threadId: string,
  userId: string,
  cwd: string,
  paths: string[],
  workflowId?: string,
): ResultAsync<void, DomainError> {
  return gitRevert(cwd, paths).map(async () => {
    threadEventBus.emit('git:reverted', {
      threadId,
      userId,
      projectId: await getProjectId(threadId),
      paths,
      cwd,
      workflowId,
    });
    invalidateCheckout(cwd);
  });
}

export function commitChanges(
  threadId: string,
  userId: string,
  cwd: string,
  message: string,
  amend?: boolean,
  noVerify?: boolean,
  workflowId?: string,
): ResultAsync<{ output: string; sha?: string }, DomainError> {
  return ResultAsync.fromSafePromise(resolveThreadIdentity(userId, threadId)).andThen((identity) =>
    gitCommit(cwd, message, identity, amend, noVerify).andThen((output) => {
      // Capture the SHA of the newly created commit (non-critical)
      return ResultAsync.fromSafePromise(
        gitRead(['rev-parse', 'HEAD'], { cwd, reject: false })
          .then((shaResult) => (shaResult.exitCode === 0 ? shaResult.stdout.trim() : undefined))
          .catch(() => undefined),
      ).map(async (commitSha) => {
        threadEventBus.emit('git:committed', {
          threadId,
          userId,
          projectId: await getProjectId(threadId),
          message,
          amend,
          cwd,
          commitSha,
          workflowId,
        });
        invalidateCheckout(cwd);
        return { output, sha: commitSha };
      });
    }),
  );
}

export function pushChanges(
  threadId: string,
  userId: string,
  cwd: string,
  workflowId?: string,
): ResultAsync<string, DomainError> {
  return ResultAsync.fromSafePromise(resolveThreadIdentity(userId, threadId)).andThen((identity) =>
    gitPush(cwd, identity).map(async (output) => {
      threadEventBus.emit('git:pushed', {
        threadId,
        userId,
        projectId: await getProjectId(threadId),
        cwd,
        workflowId,
      });
      invalidateCheckout(cwd);
      return output;
    }),
  );
}

export function pullChanges(
  threadId: string,
  userId: string,
  cwd: string,
  strategy: PullStrategy = 'ff-only',
): ResultAsync<string, DomainError> {
  return ResultAsync.fromSafePromise(resolveThreadIdentity(userId, threadId)).andThen((identity) =>
    gitPull(cwd, strategy, identity).map(async (output) => {
      threadEventBus.emit('git:pulled', {
        threadId,
        userId,
        projectId: await getProjectId(threadId),
        cwd,
        output,
      });
      invalidateCheckout(cwd);
      return output;
    }),
  );
}

export function stashChanges(
  threadId: string,
  userId: string,
  cwd: string,
): ResultAsync<string, DomainError> {
  return gitStash(cwd).map(async (output) => {
    threadEventBus.emit('git:stashed', {
      threadId,
      userId,
      projectId: await getProjectId(threadId),
      cwd,
      output,
    });
    invalidateCheckout(cwd);
    return output;
  });
}

export function stashSelectedFiles(
  threadId: string,
  userId: string,
  cwd: string,
  files: string[],
): ResultAsync<string, DomainError> {
  return gitStashFiles(cwd, files).map(async (output) => {
    threadEventBus.emit('git:stashed', {
      threadId,
      userId,
      projectId: await getProjectId(threadId),
      cwd,
      output,
    });
    invalidateCheckout(cwd);
    return output;
  });
}

export function popStash(
  threadId: string,
  userId: string,
  cwd: string,
): ResultAsync<string, DomainError> {
  return gitStashPop(cwd).map(async (output) => {
    threadEventBus.emit('git:stash-popped', {
      threadId,
      userId,
      projectId: await getProjectId(threadId),
      cwd,
      output,
    });
    invalidateCheckout(cwd);
    return output;
  });
}

export function dropStash(
  threadId: string,
  userId: string,
  cwd: string,
  stashIndex: number,
): ResultAsync<string, DomainError> {
  return gitStashDrop(cwd, `stash@{${stashIndex}}`).map(async (output) => {
    threadEventBus.emit('git:stash-dropped', {
      threadId,
      userId,
      projectId: await getProjectId(threadId),
      cwd,
      output,
    });
    invalidateCheckout(cwd);
    return output;
  });
}

export function softReset(
  threadId: string,
  userId: string,
  cwd: string,
): ResultAsync<string, DomainError> {
  return gitResetSoft(cwd).map(async (output) => {
    threadEventBus.emit('git:reset-soft', {
      threadId,
      userId,
      projectId: await getProjectId(threadId),
      cwd,
      output,
    });
    invalidateCheckout(cwd);
    return output;
  });
}

export function checkoutHash(
  threadId: string,
  userId: string,
  cwd: string,
  hash: string,
  projectId?: string,
): ResultAsync<string, DomainError> {
  return git(['checkout', hash], cwd).map(async (output) => {
    threadEventBus.emit('git:checkout', {
      threadId,
      userId,
      projectId: projectId ?? (await getProjectId(threadId)),
      cwd,
      hash,
      output,
    });
    invalidateCheckout(cwd);
    return output;
  });
}

export function revertCommit(
  threadId: string,
  userId: string,
  cwd: string,
  hash: string,
  projectId?: string,
): ResultAsync<string, DomainError> {
  return ResultAsync.fromSafePromise(resolveThreadIdentity(userId, threadId, projectId)).andThen(
    (identity) => {
      const env = identity?.githubToken ? { GH_TOKEN: identity.githubToken } : undefined;
      return git(['revert', hash, '--no-edit'], cwd, env).map(async (output) => {
        threadEventBus.emit('git:revert', {
          threadId,
          userId,
          projectId: projectId ?? (await getProjectId(threadId)),
          cwd,
          hash,
          output,
        });
        invalidateCheckout(cwd);
        return output;
      });
    },
  );
}

export function resetHard(
  threadId: string,
  userId: string,
  cwd: string,
  hash: string,
  projectId?: string,
): ResultAsync<string, DomainError> {
  return git(['reset', '--hard', hash], cwd).map(async (output) => {
    threadEventBus.emit('git:reset-hard', {
      threadId,
      userId,
      projectId: projectId ?? (await getProjectId(threadId)),
      cwd,
      hash,
      output,
    });
    invalidateCheckout(cwd);
    return output;
  });
}

/**
 * Cherry-pick a commit onto the currently checked-out branch (`git cherry-pick`).
 * Mirrors {@link revertCommit}: the per-user identity env is forwarded so the
 * new commit is authored correctly, and `--no-edit` keeps it non-interactive.
 * A conflicting pick leaves the tree mid-cherry-pick and surfaces git's error to
 * the caller — no event is emitted on failure since the cache invalidation +
 * caller-side reload already refresh the UI.
 */
export function cherryPickCommit(
  threadId: string,
  userId: string,
  cwd: string,
  hash: string,
  projectId?: string,
): ResultAsync<string, DomainError> {
  return ResultAsync.fromSafePromise(resolveThreadIdentity(userId, threadId, projectId)).andThen(
    (identity) => {
      const env = identity?.githubToken ? { GH_TOKEN: identity.githubToken } : undefined;
      return git(['cherry-pick', '--no-edit', hash], cwd, env).map((output) => {
        invalidateCheckout(cwd);
        return output;
      });
    },
  );
}

export function rebaseCurrentBranchOnto(
  threadId: string,
  userId: string,
  cwd: string,
  targetBranch: string,
  options?: { emitEvent?: boolean; projectId?: string },
): ResultAsync<string, DomainError> {
  return getCurrentBranch(cwd).andThen((currentBranch) => {
    if (!currentBranch || currentBranch === 'HEAD') {
      return errAsync(badRequest('Rebase requires a checked-out branch'));
    }
    if (currentBranch === targetBranch) {
      return errAsync(badRequest(`Already on ${targetBranch}`));
    }

    return git(['rebase', targetBranch], cwd).map(async (output) => {
      if (options?.emitEvent !== false) {
        threadEventBus.emit('git:changed', {
          threadId,
          userId,
          projectId: options?.projectId ?? (await getProjectId(threadId)),
          worktreePath: cwd,
          cwd,
          toolName: 'git-rebase',
        });
      }
      invalidateCheckout(cwd);
      return output;
    });
  });
}

export function mergeCurrentBranchInto(
  threadId: string,
  userId: string,
  cwd: string,
  targetBranch: string,
  options?: { emitEvent?: boolean; projectId?: string },
): ResultAsync<string, DomainError> {
  return getCurrentBranch(cwd).andThen((currentBranch) => {
    if (!currentBranch || currentBranch === 'HEAD') {
      return errAsync(badRequest('Merge requires a checked-out branch'));
    }
    if (currentBranch === targetBranch) {
      return errAsync(badRequest(`Already on ${targetBranch}`));
    }

    return ResultAsync.fromSafePromise(
      resolveThreadIdentity(userId, threadId, options?.projectId),
    ).andThen((identity) =>
      gitMerge(cwd, currentBranch, targetBranch, identity).map(async (output) => {
        if (options?.emitEvent !== false) {
          threadEventBus.emit('git:merged', {
            threadId,
            userId,
            projectId: options?.projectId ?? (await getProjectId(threadId)),
            sourceBranch: currentBranch,
            targetBranch,
            output,
          });
        }
        invalidateCheckout(cwd);
        return output;
      }),
    );
  });
}

/**
 * Create a new branch `name` at `startPoint` and switch to it (`git switch -c`).
 * "Create branch from here" in the commit graph — the start point is the
 * selected commit. `git switch -c` carries over any uncommitted changes and
 * fails cleanly if the branch name already exists.
 */
export function createBranchAt(
  threadId: string,
  userId: string,
  cwd: string,
  name: string,
  startPoint: string,
): ResultAsync<string, DomainError> {
  return git(['switch', '-c', name, startPoint], cwd).map((output) => {
    invalidateCheckout(cwd);
    return output;
  });
}

/**
 * Push a specific local branch to origin (the commit-graph "Push branch to
 * origin" action). Reuses the per-user identity for token auth and emits the
 * same `git:pushed` event as {@link pushChanges} so existing listeners react.
 */
export function pushBranchToOrigin(
  threadId: string,
  userId: string,
  cwd: string,
  branch: string,
  projectId?: string,
): ResultAsync<string, DomainError> {
  return ResultAsync.fromSafePromise(resolveThreadIdentity(userId, threadId, projectId)).andThen(
    (identity) =>
      gitPushBranch(cwd, branch, identity).map(async (output) => {
        // The event is kept in a thread's history: a project's folder has none.
        if (projectId === undefined) {
          threadEventBus.emit('git:pushed', {
            threadId,
            userId,
            projectId: await getProjectId(threadId),
            cwd,
          });
        }
        invalidateCheckout(cwd);
        return output;
      }),
  );
}

// ── Merge ───────────────────────────────────────────────────────

export interface MergeParams {
  threadId: string;
  userId: string;
  targetBranch?: string;
  push?: boolean;
  cleanup?: boolean;
}

export function merge(params: MergeParams): ResultAsync<string, DomainError> {
  return ResultAsync.fromPromise(
    (async () => {
      const thread = await tm.getThread(params.threadId);
      if (!thread || !thread.branch) {
        return { err: badRequest('Merge requires a thread with a branch') } as const;
      }

      const project = await getServices().projects.getProject(thread.projectId);
      if (!project) return { err: notFound('Project not found') } as const;

      // The merge runs in the main checkout and leaves it on the target branch.
      const mainBranchBefore = await getCurrentBranch(project.path).unwrapOr(null);
      return { thread, project, mainBranchBefore } as const;
    })(),
    (e) => internal(String(e)),
  )
    .andThen((lookup) => {
      if ('err' in lookup) return errAsync(lookup.err);
      const { thread, project, mainBranchBefore } = lookup;
      const sourceBranch = thread.branch;

      const targetBranch = params.targetBranch || thread.baseBranch;
      if (!sourceBranch || !targetBranch) {
        return errAsync(badRequest('No target branch specified and no baseBranch set on thread'));
      }

      return ResultAsync.fromPromise(resolveThreadIdentity(params.userId, params.threadId), (e) =>
        internal(String(e)),
      ).andThen((identity) =>
        gitMerge(
          project.path,
          sourceBranch,
          targetBranch,
          identity,
          thread.worktreePath ?? undefined,
        ).andThen((mergeOutput) => {
          if (mainBranchBefore && mainBranchBefore !== targetBranch) {
            void recordCheckoutSwitch({
              userId: params.userId,
              projectId: thread.projectId,
              threadId: params.threadId,
              fromBranch: mainBranchBefore,
              toBranch: targetBranch,
              stashed: false,
              reason: 'merged',
              origin: 'implicit',
            });
          }
          threadEventBus.emit('git:merged', {
            threadId: params.threadId,
            userId: params.userId,
            projectId: thread.projectId,
            sourceBranch,
            targetBranch,
            output: mergeOutput,
          });

          return ResultAsync.fromPromise(
            (async () => {
              if (params.push) {
                const env = identity?.githubToken ? { GH_TOKEN: identity.githubToken } : undefined;
                const pushResult = await git(['push', 'origin', targetBranch], project.path, env);
                if (pushResult.isErr()) {
                  return err<string, DomainError>(
                    internal(`Merge succeeded but push failed: ${pushResult.error.message}`),
                  );
                }
              }

              if (params.cleanup && thread.worktreePath) {
                // One recorded cleanup (stop processes, remove worktree, delete
                // branch); a failure is recorded there and never fails the merge.
                await cleanupWorkspace({
                  userId: params.userId,
                  projectId: thread.projectId,
                  projectPath: project.path,
                  threadId: params.threadId,
                  worktreePath: thread.worktreePath,
                  branch: sourceBranch,
                  deleteBranch: true,
                  reason: 'merged',
                }).match(
                  () => undefined,
                  (e) =>
                    log.warn('Cleanup after merge failed (worktree may be orphaned)', {
                      namespace: 'git',
                      worktreePath: thread.worktreePath,
                      error: e.message,
                    }),
                );
                await tm.updateThread(params.threadId, {
                  worktreePath: null,
                  branch: null,
                  mode: 'local',
                  mergedAt: new Date().toISOString(),
                });

                // Notify sidebar/client that thread structure changed
                wsBroker.emitToUser(params.userId, {
                  type: 'thread:updated',
                  threadId: params.threadId,
                  data: {
                    branch: null,
                    worktreePath: null,
                    mode: 'local',
                    mergedAt: new Date().toISOString(),
                  },
                });

                // Calculate actual unpushed commits on the target branch after merge
                let unpushedCommitCount = 0;
                const countResult = await git(
                  ['rev-list', '--count', `origin/${targetBranch}..${targetBranch}`],
                  project.path,
                );
                if (countResult.isOk()) {
                  unpushedCommitCount = parseInt(countResult.value.trim(), 10) || 0;
                }

                wsBroker.emitToUser(params.userId, {
                  type: 'git:status',
                  threadId: params.threadId,
                  data: {
                    statuses: [
                      {
                        threadId: params.threadId,
                        branchKey: `tid:${params.threadId}`,
                        state: 'merged' as const,
                        dirtyFileCount: 0,
                        unpushedCommitCount,
                        unpulledCommitCount: 0,
                        hasRemoteBranch: unpushedCommitCount > 0,
                        isMergedIntoBase: true,
                        linesAdded: 0,
                        linesDeleted: 0,
                      },
                    ],
                  },
                });
              }

              invalidateCheckout(thread.worktreePath ?? project.path);
              return ok<string, DomainError>(mergeOutput);
            })(),
            (e) => internal(String(e)),
          ).andThen((r) => r);
        }),
      );
    })
    .mapErr((e) => e ?? internal('Unknown merge error'));
}

// ── Create Pull Request ─────────────────────────────────────────

export interface CreatePRParams {
  threadId: string;
  userId: string;
  cwd: string;
  title: string;
  body: string;
  /** The branch to merge into; the thread's base branch when absent. */
  base?: string;
  draft?: boolean;
}

export function createPullRequest(params: CreatePRParams): ResultAsync<string, DomainError> {
  return ResultAsync.fromPromise(Promise.resolve(tm.getThread(params.threadId)), (e) =>
    internal(String(e)),
  ).andThen((thread) =>
    ResultAsync.fromSafePromise(resolveThreadIdentity(params.userId, params.threadId)).andThen(
      (identity) =>
        gitCreatePR(
          params.cwd,
          params.title,
          params.body,
          params.base || (thread?.baseBranch ?? undefined),
          identity,
          { draft: params.draft },
        ).andThen((prUrl) => {
          // Show the new PR on the next status refresh instead of after the TTL.
          if (thread?.branch) invalidatePRInfo(thread.branch);
          const prData = { title: params.title, url: prUrl };
          return ResultAsync.fromSafePromise(
            getServices()
              .threadEvents.saveThreadEvent(params.threadId, 'git:pr_created', prData)
              .then(() => {
                wsBroker.emitToUser(params.userId, {
                  type: 'thread:event',
                  threadId: params.threadId,
                  data: {
                    event: {
                      id: crypto.randomUUID(),
                      threadId: params.threadId,
                      type: 'git:pr_created',
                      data: JSON.stringify(prData),
                      createdAt: new Date().toISOString(),
                    },
                  },
                });
                return prUrl;
              }),
          );
        }),
    ),
  );
}
