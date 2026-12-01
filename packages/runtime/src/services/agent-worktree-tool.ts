/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 * @domain depends: ThreadService
 *
 * `funny_move_to_worktree`: the agent of a local thread gives ITS OWN thread a
 * git worktree on a new branch. Without it an agent that decides to work on a
 * branch runs `git worktree add` itself, and the thread stays on the project
 * checkout: the review panel, the branch chip and the next turn all keep
 * pointing at the old place.
 *
 * The thread becomes a worktree thread at once (mode, branch, path), but the
 * running agent process cannot change its directory, so the tool queues a
 * follow-up and tells the agent to end its turn: the follow-up starts the agent
 * again in the worktree, with the conversation rebuilt (`worktree-convert`
 * context recovery).
 *
 * Security: the thread and the user come from the grant, never from the model;
 * the tool acts only on the calling thread.
 */

import { z } from 'zod';

import { log } from '../lib/logger.js';
import { optionalBaseBranchSchema } from '../validation/schemas.js';
import type { AgentToolContext, AgentToolDefinition, AgentToolResult } from './agent-mcp-http.js';
import { isAgentRunning } from './agent-runner-control.js';
import { runsInSandbox } from './thread-context.js';
import { getThread } from './thread-manager.js';
import { sendMessage } from './thread-service/messaging.js';
import { moveThreadToWorktree } from './thread-service/update.js';

export const WORKTREE_TOOL_INSTRUCTIONS =
  'When you decide this thread should work on its own branch in a git worktree, call ' +
  'funny_move_to_worktree instead of running `git worktree add` yourself: it creates the ' +
  'worktree and moves THIS thread to it (its branch, review panel and next turns). Then ' +
  'end your turn; you are resumed in the worktree.';

interface MoveToWorktreeArgs {
  baseBranch?: string;
  next?: string;
}

function text(value: string, isError = false): AgentToolResult {
  const result: AgentToolResult = { content: [{ type: 'text', text: value }] };
  if (isError) result.isError = true;
  return result;
}

/** The follow-up that starts the agent again, in the worktree. */
function resumeMessage(branch: string, worktreePath: string, next?: string): string {
  const task = next?.trim() || 'Continue the task you were working on.';
  return (
    `This thread now runs in a git worktree at ${worktreePath}, on branch ${branch}. ` +
    `Work there from now on. ${task}`
  );
}

/**
 * Core of the tool, unit-testable without the MCP server. `threadId` and
 * `userId` are the grant's.
 */
async function moveToWorktreeForAgent(
  threadId: string,
  userId: string,
  args: MoveToWorktreeArgs,
): Promise<AgentToolResult> {
  const thread = await getThread(threadId);
  if (!thread) return text(`Thread ${threadId} was not found.`, true);
  if (runsInSandbox(thread)) {
    return text('A sandbox thread cannot move to a worktree.', true);
  }

  const moved = await moveThreadToWorktree(threadId, userId, args.baseBranch);
  if (moved.isErr()) {
    log.warn('funny_move_to_worktree failed', {
      namespace: 'agent',
      threadId,
      error: moved.error.message,
    });
    return text(`Could not move the thread to a worktree: ${moved.error.message}`, true);
  }
  const { branch, baseBranch, worktreePath, steps } = moved.value;

  // Queued while this turn runs, so it never cuts it; delivered when it ends.
  const queued = await sendMessage({
    threadId,
    userId,
    content: resumeMessage(branch, worktreePath, args.next),
    forceQueue: isAgentRunning(threadId),
  });
  const from = baseBranch ? ` from ${baseBranch}` : '';
  // Read by the thread's tool card (`WorktreeMoveCard`).
  const facts =
    `\n\nbranch: ${branch}\nworktree: ${worktreePath}` +
    steps.map((step) => `\nstep: ${step.status} ${step.label}`).join('');
  if (queued.isErr()) {
    log.warn('funny_move_to_worktree could not queue the resume message', {
      namespace: 'agent',
      threadId,
      error: queued.error.message,
    });
    return text(
      `Created the worktree ${worktreePath} on branch ${branch}${from}; this thread now runs ` +
        `there. funny could not queue the message that resumes you (${queued.error.message}): ` +
        'tell the user to send a message to continue. Make no more changes in the old directory.' +
        facts,
    );
  }
  log.info('funny_move_to_worktree moved the thread', { namespace: 'agent', threadId, branch });
  return text(
    `Created the worktree ${worktreePath} on branch ${branch}${from}; this thread now runs ` +
      'there. Uncommitted changes in the project checkout stayed there. End your turn NOW ' +
      'without changing any more files: funny resumes you in the worktree with this ' +
      'conversation.' +
      facts,
  );
}

export function worktreeToolDefinition(ctx: AgentToolContext): AgentToolDefinition {
  return {
    name: 'funny_move_to_worktree',
    description:
      'Move THIS thread to its own git worktree on a new branch: funny creates the worktree ' +
      "(and runs the project's setup commands), switches the thread to it, and resumes you " +
      'there after your turn ends. Use it, not `git worktree add`, when you decide to work ' +
      'on a branch. Only for a local thread of a project. Uncommitted changes in the ' +
      'project checkout stay there: call it before editing files.',
    schema: {
      baseBranch: optionalBaseBranchSchema.describe(
        'Branch to start from (default: the branch the project checkout is on).',
      ),
      next: z
        .string()
        .max(4_000)
        .optional()
        .describe('What to do once resumed in the worktree (default: continue the task).'),
    },
    run: (args: MoveToWorktreeArgs) => moveToWorktreeForAgent(ctx.threadId, ctx.userId, args),
  };
}
