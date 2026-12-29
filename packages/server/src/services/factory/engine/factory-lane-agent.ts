/**
 * The agent of a lane's sync or finish (openspec factory-lanes, D4 and D8):
 * a thread on the factory enabler's runtime, on the factory's scratch branch.
 */
import { eq } from 'drizzle-orm';
import { err } from 'neverthrow';

import { db } from '../../../db/index.js';
import { threads } from '../../../db/schema.js';
import { lastThreadMessage } from '../../thread-waits/thread-waits.js';
import type { ResolvedAgent } from '../flow/index.js';
import {
  laneFinishAnalysisSchema,
  type LaneFinishAnalyst,
  type LaneSyncDeps,
} from '../lanes/index.js';
import { parseRoleResult, REVIEWER_DISALLOWED_TOOLS } from '../role-runner/index.js';
import { finishRoleThreadStage } from '../runs/index.js';
import type { WatchedFactory } from '../settings/index.js';
import {
  cleanupFactoryWorktrees,
  freeLaneBranch,
  sendFactoryFollowUp,
  type KeptWorktree,
} from './factory-thread-requests.js';
import {
  launchFor,
  stageAgentOf,
  type FactoryWatcherDeps,
  type LaunchMode,
} from './factory-watcher-state.js';

/** A resolved agent as launch body fields (effort omitted: the provider's own). */
const agentFields = (agent: ResolvedAgent) => ({
  provider: agent.provider,
  model: agent.model,
  effort: agent.effort ?? undefined,
});

type LaneAgent = NonNullable<LaneSyncDeps['agent']>;

/** A launch's thread, or why there is none. */
function threadOf(
  launched: Awaited<ReturnType<ReturnType<typeof launchFor>>>,
): { threadId: string } | { error: string } {
  if (launched.isErr()) return { error: launched.error.message };
  return launched.value.threadId
    ? { threadId: launched.value.threadId }
    : { error: 'the runner returned no thread' };
}

/** A sync agent's thread: its stored status and when its last turn ended, or null when it is gone. */
async function syncThreadTurn(
  threadId: string,
): Promise<{ status: string; completedAt: string | null } | null> {
  const [row] = await db
    .select({ status: threads.status, completedAt: threads.completedAt })
    .from(threads)
    .where(eq(threads.id, threadId));
  return row ? { status: row.status, completedAt: row.completedAt ?? null } : null;
}

/** Why the agent cannot start: worktrees that hold its branch could not be removed. */
function heldBranchError(branch: string, kept: KeptWorktree[]): string {
  const where = kept
    .map((worktree) => {
      const unsaved = [
        worktree.dirtyFileCount > 0 ? `${worktree.dirtyFileCount} uncommitted file(s)` : '',
        worktree.unpushedCommitCount > 0
          ? `${worktree.unpushedCommitCount} unpushed commit(s)`
          : '',
      ].filter(Boolean);
      return `${worktree.worktreePath} (${unsaved.join(', ') || 'could not be checked'})`;
    })
    .join('; ');
  return `the branch ${branch} is held by a worktree that was kept: ${where}. Save or discard that work, remove the worktree, then try again`;
}

/**
 * The agent of a lane's sync or finish: a thread on the enabler's runtime, on
 * the factory's scratch branch, which it pushes.
 */
export function laneAgent(
  d: FactoryWatcherDeps,
  factory: WatchedFactory,
  mode: LaunchMode,
  stage: 'lane_sync' | 'lane_finish',
): LaneAgent {
  return {
    start: async (input) => {
      // The stage's agent (openspec factory-stage-agents), never what the runner would pick.
      const agent = await stageAgentOf(d, factory, stage);
      if (agent.isErr()) return { error: agent.error };
      if (mode === 'worktree') {
        // An earlier attempt's worktree may still hold the branch: free it, so
        // the new thread creates the branch from its remote copy.
        const kept = await freeLaneBranch(
          d.ports,
          { userId: factory.userId, projectId: factory.projectId, branch: input.branch },
          d.browserEvents,
        );
        if (kept.length > 0) return { error: heldBranchError(input.branch, kept) };
      }
      const launched = await launchFor(d)({
        userId: factory.userId,
        body: {
          projectId: factory.projectId,
          title: input.title,
          mode,
          // The scratch branch is the lane's head: the thread works on it and pushes it.
          baseBranch: input.baseBranch,
          baseFromRemote: mode === 'worktree',
          branch: input.branch,
          requireBranch: true,
          source: 'factory',
          permissionMode: 'autoEdit',
          ...agentFields(agent.value),
          prompt: input.prompt,
        },
      });
      return threadOf(launched);
    },
    followUp: async (threadId, content, branch) => {
      const send =
        d.followUp ??
        ((userId: string, id: string, text: string, expected?: string) =>
          sendFactoryFollowUp(d.ports, userId, id, text, expected));
      return (await send(factory.userId, threadId, content, branch)).isOk();
    },
    turn: syncThreadTurn,
  };
}

/**
 * The analysis agent of a lane's finish pull request: a read-only thread on
 * the enabler's runtime, checked out at the finish's head, that reads the
 * diff and answers a Summary and a Merge Danger (fixed by the server, like
 * the reviewer's: it cannot write).
 */
export function laneFinishAnalyst(
  d: FactoryWatcherDeps,
  factory: WatchedFactory,
  mode: LaunchMode,
): LaneFinishAnalyst {
  return {
    start: async (input) => {
      // A read-only thread: refused, not moved to another provider, when its provider cannot run read-only.
      const agent = await stageAgentOf(d, factory, 'lane_finish_analysis');
      if (agent.isErr()) return { error: agent.error };
      const launched = await launchFor(d)({
        userId: factory.userId,
        body: {
          projectId: factory.projectId,
          title: input.title,
          mode,
          baseBranch: input.branch,
          baseFromRemote: mode === 'worktree',
          source: 'factory',
          readOnly: true,
          permissionMode: 'plan',
          disallowedTools: [...REVIEWER_DISALLOWED_TOOLS],
          ...agentFields(agent.value),
          prompt: input.prompt,
        },
      });
      return threadOf(launched);
    },
    turn: syncThreadTurn,
    result: async (threadId) => {
      const message = await (d.lastThreadMessage ?? lastThreadMessage)(threadId).catch(() => null);
      return message === null
        ? err('the final message is empty')
        : parseRoleResult(laneFinishAnalysisSchema, message);
    },
    retire: async (threadId) => {
      await finishRoleThreadStage(threadId, 'factory finish analysis answered');
      await cleanupFactoryWorktrees(d.ports, factory.userId, [threadId], d.browserEvents, {
        keepUnsaved: true,
      });
    },
  };
}
