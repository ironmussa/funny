/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 * @domain emits: thread:created
 */
/** New-worktree threads: created in `setting_up`, the worktree and agent start in the background. */

import { getCurrentBranch, getDefaultBranch } from '@funny/core/git';
import { ok, type Result } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { stripInlineReferencedContent } from '../../utils/file-mentions.js';
import { startAgent } from '../agent-runner-control.js';
import { defaultBranchHead } from '../default-branch-head.js';
import { resolveIdentity } from '../git-service.js';
import { threadEventBus } from '../thread-event-bus.js';
import * as tm from '../thread-manager.js';
import { cleanupWorkspace } from '../workspace-cleanup.js';
import { wsBroker } from '../ws-broker.js';
import {
  augmentPromptReferences,
  baseProjectThreadRow,
  checkpointingFor,
  markThreadFailed,
  type ProjectThreadContext,
} from './create-context.js';
import {
  emitThreadUpdated,
  slugifyTitle,
  ThreadServiceError,
  stripReferencedFilesBlock,
  withStagedUploads,
} from './helpers.js';
import { copyThreadUploads } from './staged-uploads.js';
import { worktreeBranchName, type WorktreeBranch } from './worktree-branch.js';
import { recordWorktreeCreated, worktreeStepLog } from './worktree-created-event.js';
import { prepareWorktreeWithSetup } from './worktree-preparation.js';

/**
 * The branch a new worktree starts from. Without an explicit base the worktree
 * is created from the project checkout's HEAD, so record that branch: the git
 * status counts commits as `<base>..HEAD` while the branch has no upstream, and
 * a missing base made a pushless worktree thread show no commits (sidebar,
 * review pane) however many it had.
 */
async function worktreeBaseBranch(ctx: ProjectThreadContext): Promise<string | undefined> {
  if (ctx.params.fromDefaultBranch) {
    return (await getDefaultBranch(ctx.projectPath)).unwrapOr(null) ?? undefined;
  }
  if (ctx.resolvedBaseBranch) return ctx.resolvedBaseBranch;
  const current = await getCurrentBranch(ctx.projectPath);
  if (current.isErr()) return undefined;
  const branch = current.value.trim();
  return branch && branch !== 'HEAD' ? branch : undefined;
}

/**
 * Create the thread row in `setting_up`, persist the first message and kick
 * off worktree creation + agent start in the background.
 */
export async function createNewWorktreeThread(baseCtx: ProjectThreadContext) {
  // Adopted into the project checkout (file references are resolved against
  // it); copied into the worktree once it exists, before the agent starts.
  const ctx = {
    ...baseCtx,
    resolvedBaseBranch: await worktreeBaseBranch(baseCtx),
    params: await withStagedUploads(baseCtx.params, baseCtx.threadId, baseCtx.projectPath),
  };
  const { params, defaults, threadId, projectPath } = ctx;
  // Titles may carry the attachments block (badge) — never slug the XML.
  const slug = slugifyTitle(stripReferencedFilesBlock(ctx.titleSource));
  const projectSlug = slugifyTitle(ctx.project.name);
  const worktreeBranch = await worktreeBranchName(
    projectPath,
    params.branch,
    `${projectSlug}/${slug}-${threadId.slice(0, 6)}`,
  );
  if (params.requireBranch && params.branch && worktreeBranch.name !== params.branch.trim()) {
    throw new ThreadServiceError(
      worktreeBranch.heldBy
        ? `The branch "${params.branch}" is checked out in another worktree (${worktreeBranch.heldBy}): remove that worktree, then try again.`
        : `The branch "${params.branch}" could not be checked out: try again.`,
      409,
    );
  }
  const branchName = worktreeBranch.name;

  const thread = {
    ...baseProjectThreadRow(ctx),
    mode: params.mode,
    runtime: params.runtime || ('local' as const),
    status: 'setting_up' as const,
    branch: branchName,
    baseBranch: ctx.resolvedBaseBranch,
    worktreePath: undefined,
    fileCheckpointingEnabled: checkpointingFor(defaults.provider),
    // A held thread keeps its prompt off the conversation: its first message
    // starts it, and the same text keeps the title (`promoteIdleThread`).
    initialPrompt: params.holdAgent ? params.prompt : undefined,
  };

  await tm.createThread(thread);

  const hasInitialMessage = Boolean(
    params.prompt ||
    params.images?.length ||
    params.fileReferences?.length ||
    params.symbolReferences?.length,
  );
  if (hasInitialMessage && !params.holdAgent) {
    // The agent gets the fully augmented prompt (with file contents inlined)
    // when startAgent runs; what we persist for display is the path-only
    // metadata version. See stripInlineReferencedContent.
    const storedContent = await augmentPromptReferences(params, projectPath);
    await tm.insertMessage({
      threadId,
      role: 'user',
      content: stripInlineReferencedContent(storedContent),
      images: params.images?.length ? JSON.stringify(params.images) : null,
      model: params.model ?? null,
      permissionMode: params.permissionMode ?? null,
      effort: params.effort ?? null,
    });
  }

  threadEventBus.emit('thread:created', {
    threadId,
    projectId: ctx.projectId,
    userId: params.userId,
    cwd: projectPath,
    worktreePath: null,
    stage: 'in_progress' as const,
    status: 'setting_up',
  });

  // Background: create worktree, run post-create commands, start agent
  void setupWorktreeAndStartAgent(ctx, worktreeBranch);

  return thread;
}

/** Where the worktree starts: the caller's base, or the default branch's commit as fetched now. */
async function worktreeStart(
  ctx: ProjectThreadContext,
): Promise<Result<{ baseBranch?: string; baseFromRemote: boolean }, string>> {
  const { params, projectId, projectPath, resolvedBaseBranch } = ctx;
  if (params.fromDefaultBranch) {
    const identity = await resolveIdentity(params.userId, projectId);
    const head = await defaultBranchHead(projectPath, identity);
    return head.map(({ commit }) => ({ baseBranch: commit, baseFromRemote: false }));
  }
  return ok({
    baseBranch: resolvedBaseBranch,
    // Only with a base the caller named: the checkout's current branch
    // (the default base) may not exist on the remote at all.
    baseFromRemote: Boolean(params.baseFromRemote && params.baseBranch?.trim()),
  });
}

async function setupWorktreeAndStartAgent(
  ctx: ProjectThreadContext,
  { name: branchName, reuse }: WorktreeBranch,
): Promise<void> {
  const { params, threadId, projectPath } = ctx;
  const steps = worktreeStepLog();
  try {
    const fail = async (error: string) => {
      await recordWorktreeCreated(params.userId, threadId, {
        ok: false,
        branch: branchName,
        baseBranch: ctx.resolvedBaseBranch,
        steps: steps.list(),
        error,
      });
      await markThreadFailed(params.userId, threadId);
    };
    const start = await worktreeStart(ctx);
    if (start.isErr()) return await fail(start.error);
    const wtResult = await prepareWorktreeWithSetup({
      projectPath,
      branchName,
      reuseExistingBranch: reuse,
      ...start.value,
      fullCheckout: params.fromDefaultBranch,
      userId: params.userId,
      threadId,
      flow: 'create',
      projectId: ctx.projectId,
      observe: steps.observe,
      // A thread deleted while its setup waits for a queue place runs nothing.
      isCancelled: async () => !(await tm.getThread(threadId)),
    });
    if (wtResult.isErr()) return await fail(wtResult.error.message);
    const { path: wtPath, setupErrors } = wtResult.value;

    // The worktree path is only saved by markWorktreeReady, so a thread deleted
    // while its worktree was being prepared left the worktree and branch behind.
    if (!(await tm.getThread(threadId))) {
      await removeOrphanWorktree(ctx, wtPath, branchName, reuse);
      return;
    }

    if ((params.requireSetup || params.holdAgent) && setupErrors.length > 0) {
      await failRequiredSetup(ctx, branchName, wtPath, steps.list(), setupErrors);
      return;
    }

    // Before the thread leaves `setting_up`: the stored card replaces the live one.
    await recordWorktreeCreated(params.userId, threadId, {
      ok: true,
      branch: branchName,
      baseBranch: ctx.resolvedBaseBranch,
      worktreePath: wtPath,
      steps: steps.list(),
    });
    if (params.holdAgent) {
      await markWorktreeHeld(params.userId, threadId, branchName, wtPath);
      return;
    }
    await markWorktreeReady(params.userId, threadId, branchName, wtPath);
    await startAgentInNewWorktree(ctx, wtPath);
  } catch (err) {
    log.error('Background worktree setup failed', { threadId, error: String(err) });
    await markThreadFailed(params.userId, threadId);
  }
}

/**
 * Remove the worktree (and the branch, unless it existed before this thread)
 * of a thread that was deleted while its worktree was being prepared.
 * A reused branch is kept: it holds an earlier attempt's work.
 */
async function removeOrphanWorktree(
  ctx: ProjectThreadContext,
  wtPath: string,
  branchName: string,
  reusedBranch: boolean,
): Promise<void> {
  const { threadId, projectPath } = ctx;
  log.info('Thread deleted during worktree setup; removing its worktree', {
    namespace: 'cleanup',
    threadId,
    worktreePath: wtPath,
  });
  // Recorded as a `setup-undone` cleanup (services/workspace-cleanup.ts).
  await cleanupWorkspace({
    userId: ctx.params.userId,
    projectId: ctx.projectId,
    projectPath,
    threadId,
    worktreePath: wtPath,
    branch: branchName,
    deleteBranch: !reusedBranch,
    reason: 'setup-undone',
  }).match(
    () => undefined,
    (e) => log.warn('Failed to undo worktree setup', { namespace: 'cleanup', error: e.message }),
  );
}

/** What a failed required setup says: the first failing command and its error. */
function requiredSetupError(setupErrors: string[]): string {
  return `Worktree setup failed: ${setupErrors[0]}`.slice(0, 2000);
}

/**
 * A required setup failed (`requireSetup`): the thread fails with why, and its
 * agent never starts. The worktree stays the thread's (cleanup follows it).
 */
async function failRequiredSetup(
  ctx: ProjectThreadContext,
  branchName: string,
  worktreePath: string,
  steps: ReturnType<ReturnType<typeof worktreeStepLog>['list']>,
  setupErrors: string[],
): Promise<void> {
  const { params, threadId } = ctx;
  log.warn('Required worktree setup failed; the agent does not start', {
    namespace: 'worktree',
    threadId,
    errors: setupErrors,
  });
  await recordWorktreeCreated(params.userId, threadId, {
    ok: false,
    branch: branchName,
    baseBranch: ctx.resolvedBaseBranch,
    worktreePath,
    steps,
    error: requiredSetupError(setupErrors),
  });
  await tm.updateThread(threadId, { worktreePath });
  await markThreadFailed(params.userId, threadId);
}

/** A held thread (`holdAgent`): its worktree is ready and it waits `idle` for its first message. */
async function markWorktreeHeld(
  userId: string,
  threadId: string,
  branch: string,
  worktreePath: string,
): Promise<void> {
  await tm.updateThread(threadId, { worktreePath, status: 'idle' });
  wsBroker.emitToUser(userId, {
    type: 'worktree:setup_complete',
    threadId,
    data: { branch, worktreePath },
  });
  emitThreadUpdated(userId, threadId, { status: 'idle', branch, worktreePath });
}

/** Record the worktree on the thread, transition it to pending and notify the user. */
async function markWorktreeReady(
  userId: string,
  threadId: string,
  branch: string,
  worktreePath: string,
): Promise<void> {
  await tm.updateThread(threadId, { worktreePath, status: 'pending' });
  wsBroker.emitToUser(userId, {
    type: 'worktree:setup_complete',
    threadId,
    data: { branch, worktreePath },
  });
  emitThreadUpdated(userId, threadId, { status: 'pending', branch, worktreePath });
}

async function startAgentInNewWorktree(ctx: ProjectThreadContext, wtPath: string): Promise<void> {
  const { params, defaults, threadId } = ctx;
  // Use projectPath (not wtPath) because file references were selected from
  // the main repo; untracked/gitignored files won't exist in the freshly
  // created worktree.
  const augmentedPrompt = await augmentPromptReferences(params, ctx.projectPath);
  // Uploads live under the gitignored `.funny/uploads/`, so the new worktree does not
  // have them — copy them so the agent can Read the referenced paths.
  const copied = await copyThreadUploads(ctx.projectPath, wtPath, threadId);
  if (copied.isErr()) {
    log.warn('Failed to copy uploads into worktree', { threadId, error: copied.error.message });
  }
  try {
    const started = await startAgent(
      threadId,
      augmentedPrompt,
      wtPath,
      defaults.model,
      defaults.permissionMode,
      params.images,
      params.disallowedTools,
      params.allowedTools,
      defaults.provider,
      undefined,
      true, // skipMessageInsert — already inserted at thread creation
      params.effort,
    );
    if (started.isErr()) throw new Error(started.error.message);
  } catch (err: any) {
    log.error('Failed to start agent after worktree setup', { threadId, error: err });
    await markThreadFailed(params.userId, threadId);
  }
}
