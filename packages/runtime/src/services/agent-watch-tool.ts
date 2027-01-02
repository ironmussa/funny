/**
 * @domain subdomain: Watchers
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: application
 * @domain depends: AgentWatcherManager
 *
 * The `funny` MCP server (`funny_watch`, `funny_run_command`, `funny_stop_command`, `funny_spawn_thread`,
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

import {
  chosenThreadModel,
  offeredThreadModels,
  type OfferedThreadModel,
} from '@funny/shared/contracts/agent-thread-models';
import { SEARCH_QUERY_MAX_LENGTH } from '@funny/shared/contracts/threads';
import { FUNNY_COMMAND_TOOLS } from '@funny/shared/tool-policy';
import { z } from 'zod';

import { log } from '../lib/logger.js';
import {
  AUTOMATION_TOOL_INSTRUCTIONS,
  automationToolDefinitions,
} from './agent-automation-tools.js';
import { FACTORY_TOOL_INSTRUCTIONS, factoryToolDefinitions } from './agent-factory-tools.js';
import {
  dismissFindingToolDefinition,
  reportFindingToolDefinition,
} from './agent-finding-tools.js';
import { ISSUE_TOOL_INSTRUCTIONS, issueToolDefinitions } from './agent-issue-tools.js';
import { spawnJob, stopThreadJob } from './agent-job-manager.js';
import type {
  AgentMcpServerSpec,
  AgentToolContext,
  AgentToolDefinition,
} from './agent-mcp-http.js';
import { runWakeToolDefinitions } from './agent-run-wake-tools.js';
import {
  SECRET_TOOL_INSTRUCTIONS,
  deleteSecretToolDefinition,
  listSecretsToolDefinition,
  secretToolDefinition,
} from './agent-secret-tools.js';
import { settingsToolDefinition } from './agent-settings-tool.js';
import { THREAD_TOOL_INSTRUCTIONS, threadToolDefinitions } from './agent-thread-tools.js';
import { createOrReschedule } from './agent-watcher-manager.js';
import { WORKTREE_TOOL_INSTRUCTIONS, worktreeToolDefinition } from './agent-worktree-tool.js';
import { CHECK_INSTRUCTIONS, checkToolDefinition } from './checks/check-tool.js';
import { compilePattern } from './job-check-in.js';
import { sendRemoteData } from './remote-data-channel.js';
import type { RemoteDataRequest } from './remote-thread-data-client.js';
import { isScratchThread, spawnedThreadMode } from './thread-context.js';
import { commandCwd } from './thread-cwd.js';
import { threadLinkPath } from './thread-link.js';
import { getThread } from './thread-manager.js';
import { createAndStartThread } from './thread-service/create.js';

/**
 * The same rule for every provider. A provider's own background execution
 * tells the agent only that a command ended, and loses it when the agent's
 * process is replaced (a follow-up, a restart): a 30-minute command whose work
 * failed in a loop left its agent waiting with nothing to decide on.
 */
const SPAWN_INSTRUCTIONS =
  'Run a command that may take minutes with funny_run_command, not your own ' +
  'background execution; never launch one twice. Pass service: true for one that ' +
  'runs until stopped (emulator, dev server), or the thread waits for it.';

const WAKE_INSTRUCTIONS =
  "Use funny_watch only to check external state later (e.g. a PR's approval), " +
  'never to wait for a command; promising to check later schedules nothing.';

const MERMAID_INSTRUCTIONS =
  "funny's chat renders ```mermaid blocks as diagrams; use one when a diagram " +
  'explains better than prose.';

/**
 * The `funny` server's instructions for one spawn: only the rules about tools
 * the thread is listed, and only what a tool's own description cannot say
 * (when NOT to use it, what to use instead). Every agent pays them at every
 * start and Claude Code cuts them near 2,000 characters, so what a tool does
 * belongs in its description.
 */
export function funnyInstructions(ctx: AgentToolContext): string {
  const commands = ctx.commandTools !== false;
  return [
    commands && SPAWN_INSTRUCTIONS,
    ctx.scheduledWakes !== false && WAKE_INSTRUCTIONS,
    commands && CHECK_INSTRUCTIONS,
    THREAD_TOOL_INSTRUCTIONS,
    ctx.secretRequests !== false && SECRET_TOOL_INSTRUCTIONS,
    commands && WORKTREE_TOOL_INSTRUCTIONS,
    MERMAID_INSTRUCTIONS,
    ctx.factoryTools !== false && FACTORY_TOOL_INSTRUCTIONS,
    // The factory's sentence already says issue text is data.
    ctx.issueTools !== false && ctx.factoryTools === false && ISSUE_TOOL_INSTRUCTIONS,
    ctx.automationTools !== false && AUTOMATION_TOOL_INSTRUCTIONS,
  ]
    .filter((part) => part !== false)
    .join(' ');
}

type SpawnThreadMode = 'local' | 'worktree' | 'sandbox';

/** Args the model supplies to `funny_spawn_thread`. */
export interface SpawnThreadArgs {
  title: string;
  prompt: string;
  /** `sandbox`: a cloud machine only the server can provision. */
  mode?: SpawnThreadMode;
  /** The key of an entry its owner lets it choose (`spawnModels`). */
  model?: string;
  /** Another project of the owner (id or name); absent: the parent's project. */
  project?: string;
}

/** The server's answer to `data:spawn_thread`. */
const spawnThreadAnswer = z.union([
  z.object({ error: z.string(), message: z.string() }),
  z.object({
    threadId: z.string().min(1),
    projectId: z.string(),
    projectName: z.string(),
    mode: z.enum(['local', 'worktree', 'sandbox']),
  }),
]);

type SpawnThreadResult =
  | { ok: true; childId: string; mode: SpawnThreadMode; projectName?: string }
  | { ok: false; error: string }
  /** Nothing started: the owner was asked to approve it, and `notice` says so. */
  | { ok: false; notice: string };

/**
 * `funny_spawn_thread` with `project`, or in a sandbox: the server decides everything from the
 * stored rows (owner, the owner's role on the project, which runner serves it)
 * and starts the thread there (`server/services/agent-spawn-thread.ts`). The
 * parent is this thread, from the grant; the model only names the project
 * (none: the parent's, which the server reads from its row).
 */
export async function spawnThreadOnServer(
  parentThreadId: string,
  args: SpawnThreadArgs,
  request: RemoteDataRequest = sendRemoteData,
): Promise<SpawnThreadResult> {
  let raw: unknown;
  try {
    raw = await request('data:spawn_thread', {
      threadId: parentThreadId,
      project: args.project ?? '',
      title: args.title,
      prompt: args.prompt,
      // None named: the server takes the default of the parent's policy.
      mode: args.mode ?? '',
      model: args.model ?? '',
    });
  } catch (error) {
    log.warn('funny_spawn_thread (through the server) failed', {
      namespace: 'agent',
      parentThreadId,
      error: String(error),
    });
    return { ok: false, error: 'the server could not be reached' };
  }
  const answer = spawnThreadAnswer.safeParse(raw);
  if (!answer.success) return { ok: false, error: 'the server sent an unexpected answer' };
  const response = answer.data;
  if ('error' in response) {
    return response.error === 'needs-approval'
      ? { ok: false, notice: response.message }
      : { ok: false, error: response.message };
  }
  log.info('funny_spawn_thread created a thread through the server', {
    namespace: 'agent',
    parentThreadId,
    childThreadId: response.threadId,
    projectId: response.projectId,
  });
  return {
    ok: true,
    childId: response.threadId,
    mode: response.mode,
    projectName: response.projectName,
  };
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
  args: Pick<SpawnThreadArgs, 'title' | 'prompt'> & {
    mode?: 'local' | 'worktree';
    /** The entry of its owner's list it named; absent: the project's default. */
    choice?: OfferedThreadModel | null;
  },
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

  // Scratch threads are always local (no git/worktree).
  const mode: 'local' | 'worktree' = isScratch ? 'local' : (args.mode ?? spawnedThreadMode(parent));

  const result = await createAndStartThread({
    projectId,
    userId,
    title: args.title,
    prompt: args.prompt,
    mode,
    provider: args.choice?.provider,
    model: args.choice?.model,
    effort: args.choice?.effort,
    source: 'agent-spawn',
    parentThreadId,
    parentPermissionMode: parent.permissionMode,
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

/** What `mode` says of `local` and `worktree`, by the thread's default. */
const MODE_DESCRIPTIONS = {
  local:
    "local (default) runs the child on the parent's CURRENT branch — " +
    'do not create a new branch unless the user explicitly asks. ' +
    'worktree gives the child its own isolated git branch; only use ' +
    'it when the user requests isolation. ',
  worktree:
    'worktree (default) gives the child its own git branch and folder, made from the ' +
    "project checkout's last commit: uncommitted changes are not in it. local runs the " +
    "child in the project's own checkout, on its current branch: only for work that " +
    'changes no file, or when the user asks for it. ',
};

/** The `model` argument: what the owner offers, with their notes. None offered: no argument. */
function modelArgument(models: readonly OfferedThreadModel[]): AgentToolDefinition['schema'] {
  const [first, ...rest] = models.map(({ key }) => key);
  if (first === undefined) return {};
  const offered = models.map(
    ({ key, label, note }) => `${key} (${label})${note ? `: ${note}` : ''}`,
  );
  return {
    model: z
      .enum([first, ...rest])
      .optional()
      .describe(
        'Provider, model and thinking level of the new thread (defaults to the project ' +
          'default; a sandbox takes only Claude). Your owner offers ' +
          `these; where one has a note, follow it: ${offered.join('; ')}.`,
      ),
  };
}

/** `funny_spawn_thread`, bound to one spawn's thread/user (from the grant, never the model). */
function spawnThreadToolDefinition(ctx: AgentToolContext): AgentToolDefinition {
  const { threadId, userId } = ctx;
  return {
    name: 'funny_spawn_thread',
    description:
      'Create and START a new, independent thread to handle a subtask. The ' +
      'new thread runs in parallel with its own agent, conversation, and ' +
      '(in worktree mode) its own git branch — use it to fan a big task out ' +
      'into separate threads instead of doing everything in this one. The ' +
      'child starts in the SAME project as you unless you pass `project` ' +
      "(another of your owner's projects, by id or name), and begins working " +
      'on `prompt` immediately. Returns the new thread id.',
    schema: {
      title: z
        .string()
        .describe('Short, descriptive title for the new thread (shown in the sidebar).'),
      prompt: z
        .string()
        .describe('The initial prompt / full instructions the new thread should work on.'),
      mode: z
        .enum(['local', 'worktree', 'sandbox'])
        .optional()
        .describe(
          MODE_DESCRIPTIONS[ctx.spawnMode ?? 'local'] +
            'Forced to local for scratch threads. ' +
            "sandbox runs the child on its own cloud machine, the one the project's " +
            'settings choose; it is paid, so only use it when the user asks for a ' +
            'sandbox. It works on what is pushed to GitHub, without local changes, ' +
            'and always runs Claude.',
        ),
      ...modelArgument(ctx.spawnModels ?? offeredThreadModels(null)),
      project: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Start the thread in another of your owner's projects: its id or exact " +
            'name. Omit it to stay in this project. A wrong name answers with the ' +
            "list of projects. When the project is on another of your owner's " +
            'runners, the user approves the thread on a card first.',
        ),
    },
    run: async (args) => {
      // parentThreadId + userId come from the closure, never the model.
      const { mode, title, prompt } = args;
      const spawn = async () => {
        // The server looks the model up itself, in the list as it is now.
        if (args.project !== undefined || mode === 'sandbox') {
          return spawnThreadOnServer(threadId, args);
        }
        const choice = chosenThreadModel(args.model ?? '', ctx.spawnModels);
        if (choice.isErr()) return { ok: false as const, error: choice.error };
        return spawnThreadForAgent(threadId, userId, { title, prompt, mode, choice: choice.value });
      };
      const result = await spawn();
      if ('notice' in result) {
        return { content: [{ type: 'text' as const, text: result.notice }] };
      }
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
              `Spawned thread "${args.title}" (id ${result.childId}, link ${threadLinkPath(result.childId)}) in ${result.mode} mode` +
              ('projectName' in result && result.projectName
                ? ` in project "${result.projectName}". `
                : '. ') +
              (result.mode === 'sandbox'
                ? 'Its machine is being set up and the agent starts when it is ready; ' +
                  'a setup failure shows in that thread.'
                : `It's running independently now — you don't need to wait for it.`),
          },
        ],
      };
    },
  };
}

/** `funny_run_command` and `funny_stop_command`, bound to one spawn's thread/user. */
function jobToolDefinitions(threadId: string, userId: string): AgentToolDefinition[] {
  return [
    {
      name: 'funny_run_command',
      description:
        'Run a long shell command on THIS thread, outside your turn. For a process ' +
        'that runs until stopped (an emulator, a dev server, a log tail) pass ' +
        '`service: true`: otherwise the thread counts as working, and the ' +
        "user's messages wait, until it ends. The " +
        'process runs detached (its own session, reparented to init), so it ' +
        'survives your turn ending, the harness reaping background processes, ' +
        'and a runner restart — unlike a plain `cmd &`. funny captures ' +
        'stdout/stderr to a logfile and wakes you when the command finishes, ' +
        'with the exit code and the log tail. While it runs the ' +
        'user sees its output in the thread, and funny wakes you with the new ' +
        'output only when there is something to decide: it prints nothing for ' +
        '`quietMinutes`, or its output matches `wakeOnOutput`; you then let it ' +
        'run or stop it with funny_stop_command. Make the command print its progress ' +
        'and its failures: you are told only what it prints. Never relaunch a ' +
        'command that is still running, and never wait for it with `sleep` or read ' +
        'its log yourself: end your turn and let funny wake you.',
      schema: {
        command: z.string().describe('The shell command to run (executed via bash -c).'),
        cwd: z
          .string()
          .optional()
          .describe(
            "Working directory to run in (defaults to the thread's directory; a relative path " +
              'is taken from it).',
          ),
        label: z.string().optional().describe('Short human-readable label shown in the UI.'),
        checkInMinutes: z
          .number()
          .positive()
          .optional()
          .describe(
            'Also wake you on a schedule while the job runs: first after this many ' +
              'minutes, then twice as long each time, up to 30. Off unless given.',
          ),
        quietMinutes: z
          .number()
          .nonnegative()
          .optional()
          .describe(
            'Wake you when the job prints nothing for this many minutes (default 5; 0 for a ' +
              'command that is silent by design).',
          ),
        wakeOnOutput: z
          .string()
          .optional()
          .describe(
            'Case-insensitive regular expression; wake you at once when new output matches ' +
              'it, e.g. `error|retry|backoff`.',
          ),
        service: z
          .boolean()
          .optional()
          .describe(
            'True for a process that runs until stopped (an emulator, a dev server, a log ' +
              'tail): the thread does not wait for it, and its silence wakes nobody unless ' +
              '`quietMinutes` is given. Its end still wakes you.',
          ),
      },
      run: async (args) => {
        if (args.wakeOnOutput && !compilePattern(args.wakeOnOutput)) {
          return {
            content: [
              {
                type: 'text' as const,
                text: `wakeOnOutput is not a valid regular expression: ${args.wakeOnOutput}. Nothing was launched.`,
              },
            ],
            isError: true,
          };
        }
        const cwd = await commandCwd(threadId, args.cwd);
        if (cwd.isErr()) {
          return {
            content: [{ type: 'text' as const, text: `${cwd.error} Nothing was launched.` }],
            isError: true,
          };
        }
        const job = await spawnJob({
          threadId,
          userId,
          command: args.command,
          cwd: cwd.value,
          label: args.label,
          kind: args.service ? 'service' : 'command',
          checkIn: {
            ...(args.checkInMinutes != null && { firstMinutes: args.checkInMinutes }),
            ...(args.quietMinutes != null && { quietMinutes: args.quietMinutes }),
            ...(args.wakeOnOutput && { pattern: args.wakeOnOutput }),
          },
        });
        return {
          content: [
            {
              type: 'text' as const,
              text:
                `Launched command ${job.label ? `"${job.label}" ` : ''}(id ${job.id}, ` +
                `pid ${job.pid}). It runs detached, and the user sees its output in the ` +
                `thread. I'll wake you with its exit code and output when it finishes, or ` +
                `sooner if it needs a decision. Do not sleep, poll or read its log ` +
                `yourself: end your turn now.`,
            },
          ],
        };
      },
    },
    {
      name: 'funny_stop_command',
      description:
        'Stop a command THIS thread started with funny_run_command or a background ' +
        'funny_run_checks, by the id its launch and its reports give. Use it when a ' +
        'report shows the command stuck or failing, before you try another approach.',
      schema: {
        commandId: z.string().describe('The id of the command.'),
      },
      run: async (args) => {
        const id = args.commandId;
        const status = await stopThreadJob(id, threadId, userId);
        if (status === null) {
          return {
            content: [{ type: 'text' as const, text: `This thread has no command ${id}.` }],
            isError: true,
          };
        }
        const text =
          status === 'cancelled'
            ? `Stopped command ${id}.`
            : `Command ${id} had already ended (${status}); nothing to stop.`;
        return { content: [{ type: 'text' as const, text }] };
      },
    },
  ];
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
    ...jobToolDefinitions(threadId, userId),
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
          .max(SEARCH_QUERY_MAX_LENGTH)
          .optional()
          .describe('Substring to find in message text (case-insensitive by default).'),
        author: z
          .string()
          .max(SEARCH_QUERY_MAX_LENGTH)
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
            `"${r.threadTitle}" (thread ${r.threadId}, link ${threadLinkPath(r.threadId)}, msg ${r.messageId})\n    ${r.snippet}`,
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
    spawnThreadToolDefinition(ctx),
    ...threadToolDefinitions(ctx),
    ...(ctx.secretRequests === false ? [] : [secretToolDefinition(ctx)]),
    // Names only, never a value: listed also where the thread may not ask for a
    // secret (an orchestrator names in a brief the ones a task needs).
    listSecretsToolDefinition(ctx),
    ...(ctx.secretDeletion === false ? [] : [deleteSecretToolDefinition(ctx)]),
    worktreeToolDefinition(ctx),
    checkToolDefinition(threadId, userId),
    // Left out where the server would refuse them (scratch, sandbox, read-only,
    // factory threads), so their schemas cost such a thread no context. The
    // server stays the guard: the runner's code is not.
    ...(ctx.factoryTools === false
      ? []
      : [
          ...factoryToolDefinitions(ctx),
          dismissFindingToolDefinition(ctx),
          ...runWakeToolDefinitions(ctx),
        ]),
    // Only the thread implementing a factory run reports findings (absent: not listed).
    ...(ctx.findingReports === true ? [reportFindingToolDefinition(ctx)] : []),
    // The issue tools need no factory: issues exist without one.
    ...(ctx.issueTools === false ? [] : issueToolDefinitions(ctx)),
    ...(ctx.settingsTool === false ? [] : [settingsToolDefinition(ctx)]),
    ...(ctx.automationTools === false ? [] : automationToolDefinitions(ctx)),
  ];
  const hidden = new Set<string>();
  // Not listed rather than refused: the agent plans around the tools it sees.
  if (ctx.scheduledWakes === false) hidden.add('funny_watch');
  if (ctx.spawnTool === false) hidden.add('funny_spawn_thread');
  if (ctx.commandTools === false) for (const name of FUNNY_COMMAND_TOOLS) hidden.add(name);
  return tools.filter((tool) => !hidden.has(tool.name));
}

/**
 * The `funny` server as served to every agent (`agent-mcp-http.ts`). Always
 * loaded — never deferred behind tool search — so the agent can always reach
 * `funny_watch`.
 */
export const FUNNY_MCP_SERVER: AgentMcpServerSpec = {
  name: 'funny',
  instructions: funnyInstructions,
  alwaysLoad: true,
  tools: watchToolDefinitions,
};
