/**
 * @domain subdomain: Watchers
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: application
 * @domain depends: AgentWatcherManager
 *
 * The `funny` MCP server (`funny_watch`, `funny_spawn`, `funny_spawn_thread`,
 * `funny_search_threads`, `funny_read_thread` / `funny_thread_changes`
 * (`agent-thread-tools.ts`), `funny_run_checks`, the `funny_factory_*` tools of
 * `agent-factory-tools.ts`, and the `funny_automation_*` tools of
 * `agent-automation-tools.ts`), served to every agent over loopback HTTP
 * (`agent-mcp-http.ts`) whatever its provider.
 *
 * `funny_watch` is the SOLE creation path for a watcher (a deferred-wake
 * "snooze"). It is injected on every spawn with `alwaysLoad: true`, so the
 * agent can always reach it — the reliability invariant depends on it never
 * being "not configured". The one thread that does not get it is an issue
 * factory thread (`canScheduleWakes`, `thread-context.ts`). The handlers run in the runner with the spawn's
 * `threadId`/`userId` from its token grant.
 *
 * Tool name as seen by the model: `mcp__funny__funny_watch`.
 */

import { z } from 'zod';

import { log } from '../lib/logger.js';
import {
  AUTOMATION_TOOL_INSTRUCTIONS,
  automationToolDefinitions,
} from './agent-automation-tools.js';
import { FACTORY_TOOL_INSTRUCTIONS, factoryToolDefinitions } from './agent-factory-tools.js';
import { spawnJob } from './agent-job-manager.js';
import type {
  AgentMcpServerSpec,
  AgentToolContext,
  AgentToolDefinition,
} from './agent-mcp-http.js';
import { THREAD_TOOL_INSTRUCTIONS, threadToolDefinitions } from './agent-thread-tools.js';
import { createOrReschedule } from './agent-watcher-manager.js';
import { WORKTREE_TOOL_INSTRUCTIONS, worktreeToolDefinition } from './agent-worktree-tool.js';
import { CHECK_INSTRUCTIONS, checkToolDefinition } from './checks/check-tool.js';
import { isScratchThread } from './thread-context.js';
import { getThread } from './thread-manager.js';
import { createAndStartThread } from './thread-service/create.js';

const WATCH_INSTRUCTIONS =
  'For long-running commands, prefer your native background execution and ' +
  'completion notifications when available. Follow the existing native task; ' +
  'never launch the same command again through funny_spawn or schedule ' +
  'funny_watch just to wait for its completion. If native background execution ' +
  'is unavailable and funny_spawn is listed, use it as a fallback to launch ' +
  'a detached process and receive its result. Use funny_watch only to schedule ' +
  'a future check of external state (for example, whether a PR was approved) ' +
  'when no native scheduled wake is available. A promise to check later does ' +
  'not schedule a wake; call the scheduling tool before ending your turn. ' +
  'To delegate a subtask into its OWN independent thread (it runs in parallel ' +
  'with its own agent and conversation), use funny_spawn_thread — the new ' +
  'thread starts in the same project on the SAME current branch by default and ' +
  'begins working on the prompt you give it immediately. Only pass ' +
  'mode:"worktree" when the user explicitly wants the subtask on its own ' +
  'isolated branch. To recall something from your past conversations, use ' +
  'funny_search_threads — it searches across your threads by message text, ' +
  'author, and/or time range. ' +
  THREAD_TOOL_INSTRUCTIONS +
  ' ' +
  WORKTREE_TOOL_INSTRUCTIONS +
  " funny's chat renders fenced " +
  '```mermaid blocks as diagrams — use one when a diagram explains better ' +
  'than prose. Other diagram languages render only if the user installed a ' +
  'visualizer for them. ' +
  CHECK_INSTRUCTIONS +
  ' ' +
  FACTORY_TOOL_INSTRUCTIONS +
  ' ' +
  AUTOMATION_TOOL_INSTRUCTIONS;

/** Args the model supplies to `funny_spawn_thread`. */
export interface SpawnThreadArgs {
  title: string;
  prompt: string;
  mode?: 'local' | 'worktree';
  model?: 'haiku' | 'sonnet' | 'opus';
}

/**
 * Core of the `funny_spawn_thread` tool, factored out so it is unit-testable
 * without going through the SDK MCP server wrapper.
 *
 * Security invariant: `parentThreadId` and `userId` come from the spawn's
 * closure — NEVER from the model. The child's `projectId` / scratch-ness is
 * read from the parent row in the DB, and the closure `userId` is what we pass
 * to `createAndStartThread`, so a thread can only ever spawn siblings for its
 * own owner (runner isolation holds for free).
 */
export async function spawnThreadForAgent(
  parentThreadId: string,
  userId: string,
  args: SpawnThreadArgs,
): Promise<
  { ok: true; childId: string; mode: 'local' | 'worktree' } | { ok: false; error: string }
> {
  const parent = await getThread(parentThreadId);
  if (!parent) {
    return { ok: false, error: `parent thread ${parentThreadId} was not found` };
  }

  const isScratch = isScratchThread(parent);
  const projectId = parent.projectId || null;
  if (!isScratch && !projectId) {
    return { ok: false, error: 'parent thread has no project' };
  }

  // Default to 'local' (run on the parent's current branch — no new branch
  // unless the user explicitly asks for worktree). Scratch threads are always
  // local (no git/worktree).
  const mode: 'local' | 'worktree' = isScratch ? 'local' : (args.mode ?? 'local');

  const result = await createAndStartThread({
    projectId,
    userId,
    title: args.title,
    prompt: args.prompt,
    mode,
    model: args.model,
    source: 'agent-spawn',
    parentThreadId,
    isScratch,
  });

  if (result.isErr()) {
    log.warn('funny_spawn_thread failed', {
      namespace: 'agent',
      parentThreadId,
      userId,
      error: result.error.message,
    });
    return { ok: false, error: result.error.message };
  }

  log.info('funny_spawn_thread created child thread', {
    namespace: 'agent',
    parentThreadId,
    childThreadId: result.value.id,
    userId,
    mode,
  });
  return { ok: true, childId: result.value.id, mode };
}

/**
 * The tools of the `funny` server, bound to one spawn's thread/user (from the
 * grant, never from the model).
 */
export function watchToolDefinitions(ctx: AgentToolContext): AgentToolDefinition[] {
  const { threadId, userId } = ctx;
  const tools: AgentToolDefinition[] = [
    {
      name: 'funny_watch',
      description:
        'Schedule a deferred wake ("snooze") on THIS thread. funny wakes you ' +
        'after the delay to check external state when no native scheduled wake ' +
        'is available. Do not use this to wait for native background task ' +
        'completion notifications. Reuse the same `key` to reschedule/extend ' +
        'an existing watcher instead of creating a duplicate.',
      schema: {
        key: z
          .string()
          .describe('Stable id for the thing you are watching; reuse it to reschedule/extend.'),
        label: z.string().describe('Short human-readable label shown in the UI.'),
        delayMinutes: z
          .number()
          .positive()
          .describe('Minutes to wait before waking you (clamped to a 1-minute minimum).'),
        maxWakes: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Max number of times to wake you before giving up (default 20).'),
        deadlineMinutes: z
          .number()
          .positive()
          .optional()
          .describe('Hard lifetime ceiling in minutes (default 60).'),
      },
      run: async (args) => {
        const watcher = await createOrReschedule({
          threadId,
          userId,
          key: args.key,
          label: args.label,
          delayMs: Math.round(args.delayMinutes * 60_000),
          maxWakes: args.maxWakes,
          deadlineMs:
            args.deadlineMinutes != null ? Math.round(args.deadlineMinutes * 60_000) : undefined,
        });
        const nextIso = new Date(watcher.nextWakeAt).toISOString();
        return {
          content: [
            {
              type: 'text' as const,
              text:
                `Scheduled watcher "${watcher.label}" (id ${watcher.id}). ` +
                `I'll wake you at ${nextIso}. You can end your turn now — ` +
                `you'll be re-prompted then to re-check.`,
            },
          ],
        };
      },
    },
    {
      name: 'funny_spawn',
      description:
        'Launch a long-running shell command as a durable background job on ' +
        'THIS thread. The process runs detached (its own session, reparented ' +
        'to init), so it survives your turn ending, the harness reaping ' +
        'background jobs, and a runner restart — unlike a plain `cmd &`. funny ' +
        'captures stdout/stderr to a logfile and wakes you when the job ' +
        'finishes, with the exit code and the log tail. Use only when native ' +
        'background execution is unavailable. Never relaunch a command ' +
        'already running as a native task.',
      schema: {
        command: z.string().describe('The shell command to run (executed via bash -c).'),
        cwd: z
          .string()
          .optional()
          .describe('Working directory to run in (defaults to the runner cwd).'),
        label: z.string().optional().describe('Short human-readable label shown in the UI.'),
        wakeInMinutes: z
          .number()
          .positive()
          .optional()
          .describe('Also wake you mid-run after this many minutes (in addition to on finish).'),
      },
      run: async (args) => {
        const job = await spawnJob({
          threadId,
          userId,
          command: args.command,
          cwd: args.cwd,
          label: args.label,
          wakeInMinutes: args.wakeInMinutes,
        });
        return {
          content: [
            {
              type: 'text' as const,
              text:
                `Launched background job ${job.label ? `"${job.label}" ` : ''}(id ${job.id}, ` +
                `pid ${job.pid}). Output → ${job.logPath}. It runs detached; ` +
                `I'll wake you when it finishes. You can end your turn now.`,
            },
          ],
        };
      },
    },
    {
      name: 'funny_search_threads',
      description:
        'Search across YOUR threads (past conversations) by message text, ' +
        'author, and/or a time range. Returns matching messages with their ' +
        'thread title/id, role/author, timestamp and a text snippet — use it ' +
        'to recall where something was discussed before. At least one of ' +
        '`query`, `author`, `since`, or `until` must be provided.',
      schema: {
        query: z
          .string()
          .optional()
          .describe('Substring to find in message text (case-insensitive by default).'),
        author: z
          .string()
          .optional()
          .describe('Filter by message author (substring match), e.g. a model name or username.'),
        since: z
          .string()
          .optional()
          .describe('Only messages at/after this ISO-8601 timestamp (e.g. 2026-06-01T00:00:00Z).'),
        until: z.string().optional().describe('Only messages at/before this ISO-8601 timestamp.'),
        limit: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Max matches to return (default 50, max 500).'),
        caseSensitive: z
          .boolean()
          .optional()
          .describe('Match `query` case-sensitively (default false).'),
      },
      run: async (args) => {
        if (!args.query?.trim() && !args.author?.trim() && !args.since && !args.until) {
          return {
            content: [
              {
                type: 'text' as const,
                text: 'Provide at least one filter: query, author, since, or until.',
              },
            ],
            isError: true,
          };
        }
        const { remoteSearchThreads } = await import('./remote-thread-data-client.js');
        const results = await remoteSearchThreads({
          query: args.query,
          author: args.author,
          since: args.since,
          until: args.until,
          limit: args.limit,
          caseSensitive: args.caseSensitive,
        });
        if (results.length === 0) {
          return {
            content: [{ type: 'text' as const, text: 'No matching messages found.' }],
          };
        }
        const lines = results.map(
          (r) =>
            `• [${r.timestamp}] ${r.role}${r.author ? ` (${r.author})` : ''} in ` +
            `"${r.threadTitle}" (thread ${r.threadId}, msg ${r.messageId})\n    ${r.snippet}`,
        );
        return {
          content: [
            {
              type: 'text' as const,
              text:
                `Found ${results.length} matching message${results.length === 1 ? '' : 's'}:\n` +
                lines.join('\n'),
            },
          ],
        };
      },
    },
    {
      name: 'funny_spawn_thread',
      description:
        'Create and START a new, independent thread to handle a subtask. The ' +
        'new thread runs in parallel with its own agent, conversation, and ' +
        '(in worktree mode) its own git branch — use it to fan a big task out ' +
        'into separate threads instead of doing everything in this one. The ' +
        'child starts in the SAME project as you and begins working on ' +
        '`prompt` immediately. Returns the new thread id.',
      schema: {
        title: z
          .string()
          .describe('Short, descriptive title for the new thread (shown in the sidebar).'),
        prompt: z
          .string()
          .describe('The initial prompt / full instructions the new thread should work on.'),
        mode: z
          .enum(['local', 'worktree'])
          .optional()
          .describe(
            "local (default) runs the child on the parent's CURRENT branch — " +
              'do not create a new branch unless the user explicitly asks. ' +
              'worktree gives the child its own isolated git branch; only use ' +
              'it when the user requests isolation. Forced to local for scratch threads.',
          ),
        model: z
          .enum(['haiku', 'sonnet', 'opus'])
          .optional()
          .describe('Model for the new thread (defaults to the project default).'),
      },
      run: async (args) => {
        // parentThreadId + userId come from the closure, never the model.
        const result = await spawnThreadForAgent(threadId, userId, args);
        if (!result.ok) {
          return {
            content: [{ type: 'text' as const, text: `Could not spawn a thread: ${result.error}` }],
            isError: true,
          };
        }
        return {
          content: [
            {
              type: 'text' as const,
              text:
                `Spawned thread "${args.title}" (id ${result.childId}) in ${result.mode} mode. ` +
                `It's running independently now — you don't need to wait for it.`,
            },
          ],
        };
      },
    },
    ...threadToolDefinitions(ctx),
    worktreeToolDefinition(ctx),
    checkToolDefinition(threadId, userId),
    // The server refuses these where the thread may not use them (scratch,
    // sandbox, read-only, factory threads): the runner's code is not the guard.
    ...factoryToolDefinitions(ctx),
    ...automationToolDefinitions(ctx),
  ];
  const hidden = new Set<string>();
  if (ctx.nativeBackgroundJobs) hidden.add('funny_spawn');
  // Not listed rather than refused: the agent plans around the tools it sees.
  if (ctx.scheduledWakes === false) hidden.add('funny_watch');
  return tools.filter((tool) => !hidden.has(tool.name));
}

/**
 * The `funny` server as served to every agent (`agent-mcp-http.ts`). Always
 * loaded — never deferred behind tool search — so the agent can always reach
 * `funny_watch`.
 */
export const FUNNY_MCP_SERVER: AgentMcpServerSpec = {
  name: 'funny',
  instructions: WATCH_INSTRUCTIONS,
  alwaysLoad: true,
  tools: watchToolDefinitions,
};
