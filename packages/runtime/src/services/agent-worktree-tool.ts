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
 * The thread becomes a worktree thread as soon as the checkout exists (mode,
 * branch, path), but the running agent process cannot change its directory,
 * so the tool tells the agent to end its turn. The worktree's setup commands
 * (`bun install`…) go on after the tool returns; when they end, a follow-up
 * starts the agent again in the worktree, with the conversation rebuilt
 * (`worktree-convert` context recovery).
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
import type { LeftFile } from './thread-service/carry-changes.js';
import { sendMessage } from './thread-service/messaging.js';
import { moveThreadToWorktree, type WorktreeSetupStep } from './thread-service/update.js';

export const WORKTREE_TOOL_INSTRUCTIONS =
  'To work on your own branch, call funny_move_to_worktree instead of running ' +
  '`git worktree add`, then end your turn: you are resumed in the worktree.';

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
function resumeMessage(
  branch: string,
  worktreePath: string,
  setupSteps: WorktreeSetupStep[],
  carried: string[],
  next?: string,
): string {
  const task = next?.trim() || 'Continue the task you were working on.';
  const failed = setupSteps.flatMap((step) => (step.status === 'failed' ? [step.label] : []));
  const setup = failed.length
    ? ` The worktree's setup did not finish: ${failed.join('; ')} failed. Run what you need ` +
      'of it yourself before relying on it (dependencies, generated files).'
    : '';
  const changes =
    carried.length > 0
      ? ` Your uncommitted changes to ${carried.join(', ')} are in the worktree.`
      : '';
  return (
    `This thread now runs in a git worktree at ${worktreePath}, on branch ${branch}. ` +
    `Work there from now on.${changes}${setup} ${task}`
  );
}

/** `value` on one line, for a fact line of the result. */
function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** What happened to the uncommitted changes of the files the thread edited. */
function changesReport(carried: string[], left: LeftFile[]): string {
  const lines: string[] = [];
  if (carried.length > 0) {
    lines.push(
      'Moved your uncommitted changes to the worktree (discarded from the project checkout, ' +
        `undoable from funny's activity panel): ${carried.join(', ')}.`,
    );
  }
  if (left.length > 0) {
    lines.push(
      'Still changed in the project checkout, NOT in the worktree: ' +
        left.map((file) => `${file.path} (${file.reason})`).join('; ') +
        '.',
    );
  }
  if (lines.length === 0) lines.push('No uncommitted changes of files you edited had to move.');
  lines.push(
    'Only files written with Edit, Write, MultiEdit or NotebookEdit are moved; changes made ' +
      'through Bash, or by anyone else, stay in the project checkout.',
  );
  return lines.join(' ');
}

/**
 * Once the worktree's setup ends, start the agent again in it (queued while
 * its turn still runs, so it never cuts it).
 */
async function resumeInWorktree(
  threadId: string,
  userId: string,
  moved: {
    branch: string;
    worktreePath: string;
    setup: Promise<WorktreeSetupStep[]>;
    carried: string[];
  },
  next?: string,
): Promise<void> {
  const setupSteps = await moved.setup;
  const queued = await sendMessage({
    threadId,
    userId,
    content: resumeMessage(moved.branch, moved.worktreePath, setupSteps, moved.carried, next),
    forceQueue: isAgentRunning(threadId),
    deliverWhileJobRuns: true,
  });
  if (queued.isErr()) {
    log.warn('funny_move_to_worktree could not send the resume message', {
      namespace: 'agent',
      threadId,
      error: queued.error.message,
    });
  }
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
  const { branch, baseBranch, worktreePath, steps, reused, carried, left } = moved.value;
  void resumeInWorktree(threadId, userId, moved.value, args.next);

  const from = baseBranch && !reused ? ` from ${baseBranch}` : '';
  const created = reused
    ? `Reused the worktree ${worktreePath} on branch ${branch}, left by an earlier move of this thread that did not finish`
    : `Created the worktree ${worktreePath} on branch ${branch}${from}`;
  // Read by the thread's tool card (`WorktreeMoveCard`).
  const facts =
    `\n\nbranch: ${branch}\nworktree: ${worktreePath}` +
    steps.map((step) => `\nstep: ${step.status} ${step.label}`).join('') +
    carried.map((file) => `\ncarried: ${file}`).join('') +
    left.map((file) => `\nleft: ${file.path}\t${oneLine(file.reason)}`).join('');
  log.info('funny_move_to_worktree moved the thread', { namespace: 'agent', threadId, branch });
  return text(
    `${created}; this thread now runs there. ${changesReport(carried, left)} ` +
      "The worktree's setup commands (installing dependencies, …) go on in " +
      'the background. End your turn NOW without changing any more files: when the setup ' +
      'ends, funny resumes you in the worktree with this conversation. If you are resumed ' +
      'without that message, the setup was cut off: run it yourself in the worktree.' +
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
      'on a branch. Only for a local thread of a project. The unstaged changes of the files ' +
      'you wrote with Edit, Write, MultiEdit or NotebookEdit move to the worktree (and leave ' +
      'the project checkout); changes made through Bash, staged changes and changes by ' +
      'anyone else stay in the project checkout. If an earlier call was cut off, call it ' +
      'again: it reuses the worktree that call left.',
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
