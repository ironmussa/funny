/**
 * @domain subdomain: Agent Checks
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: application
 * @domain emits: agent:check_run
 * @domain depends: CheckToolchain, CheckRunner, AgentJobManager
 *
 * `funny_run_checks` on the `funny` MCP server: the agent names a kind of
 * check, funny picks the project's command, runs it with live progress for
 * the thread's widget and answers with a summary instead of the log. With
 * `background: true` the run is a durable job (`funny_run_command`'s guarantees)
 * that wakes the agent with the summary.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ordinal } from '@funny/core/ports';
import type { WSEvent } from '@funny/shared';
import { CHECK_KINDS, checkInputKey } from '@funny/shared/checks';
import type { SecretValue } from '@funny/shared/project-secrets';
import { nanoid } from 'nanoid';
import type { Result } from 'neverthrow';
import { z } from 'zod';

import { DATA_DIR } from '../../lib/data-dir.js';
import { log } from '../../lib/logger.js';
import { ensurePrivateDirectory } from '../../lib/private-directory.js';
import type { AgentToolDefinition, AgentToolExtra, AgentToolResult } from '../agent-mcp-http.js';
import { tmpAssetsPathFor } from '../thread-context.js';
import { threadCwd } from '../thread-cwd.js';
import { wsBroker } from '../ws-broker.js';
import { recordCheckRun } from './check-run-metric.js';
import { checkSecrets } from './check-secrets.js';
import { acquireChecksPlace, type ChecksPlace } from './checks-queue.js';
import { abandonRun } from './run-owner.js';
import { openQueuedRun, runCheck } from './runner.js';
import { summarizeCheckRun } from './summary.js';
import { planCheck, type CheckPlan, type CheckRequest } from './toolchain.js';

const NS = 'checks';

/**
 * A synchronous run's budget. The MCP listener has no idle cutoff for tool
 * calls and funny raises Codex's MCP tool timeout to match (core
 * `codex-mcp.ts`), so this is the only limit; longer runs go in the background.
 */
const SYNC_TIMEOUT_MS = 30 * 60_000;

export const CHECK_INSTRUCTIONS =
  'Run tests, type checks, linters, formatters and builds with ' +
  'mcp__funny__funny_run_checks instead of Bash (not `npx vitest`, `tsc`, ' +
  '`bun run lint`), a custom command included: a Bash run shows the user only ' +
  'raw output.';

const description =
  "Run the project's tests, type check, lint, format or build, and get a " +
  'compact summary: totals and failures as file:line with their message ' +
  '(the output tail only when a failure reported none). funny picks the ' +
  'command from the project (the one its .funny.json `checks` declares, else ' +
  'its package.json scripts, else the installed ' +
  'tool: vitest, jest, bun test, node --test, playwright, pytest, tsc, mypy, oxlint, ' +
  'eslint, ruff, prettier, oxfmt, cargo, go) and shows its progress live in ' +
  'the thread. Pass `command` for a custom invocation instead of running it ' +
  'in Bash, and globs in `scope` (not `$(ls …)`). Do not trim the output ' +
  'yourself (`| tail`, `| grep`): the summary is already short. `format` ' +
  'rewrites files (it runs the formatter in write ' +
  'mode). `verify` runs lint + typecheck + test. Runs longer than 30 minutes ' +
  'are stopped unless `background: true`, which runs them as a durable job ' +
  'and wakes you with the summary when they finish.';

const schema = {
  kind: z.enum(CHECK_KINDS).describe('What to run.'),
  scope: z
    .array(z.string())
    .optional()
    .describe('Files, directories, packages or test patterns to limit the run to.'),
  filter: z
    .string()
    .optional()
    .describe('Test name filter (vitest/jest -t, node --test-name-pattern, pytest -k, go -run).'),
  command: z
    .string()
    .optional()
    .describe('Exact shell command to run instead of the detected one; still instrumented.'),
  background: z
    .boolean()
    .optional()
    .describe('Run as a durable background job and wake me with the summary when it ends.'),
};

type Args = z.infer<z.ZodObject<typeof schema>>;

const text = (body: string, isError = false): AgentToolResult => ({
  content: [{ type: 'text', text: body }],
  isError: isError || undefined,
});

/** Where a run's progress file goes: the user's previewable-assets dir. */
function progressPathFor(userId: string, runId: string): Result<string, string> {
  const assets = tmpAssetsPathFor(userId);
  return ensurePrivateDirectory(assets)
    .andThen(() => ensurePrivateDirectory(join(assets, 'checks')))
    .map((dir) => join(dir, `${runId}.json`));
}

/**
 * Write the plan a background run executes, in the runner's own data directory:
 * its commands run as this user, so nobody else may put another plan there.
 */
function writeCheckSpec(runId: string, plan: CheckPlan, progressPath: string): string {
  const dir = join(DATA_DIR, 'check-plans');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const spec = join(dir, `${runId}.plan.json`);
  writeFileSync(spec, JSON.stringify({ plan, progressPath }), { mode: 0o600 });
  return spec;
}

function announce(
  userId: string,
  threadId: string,
  data: Extract<WSEvent, { type: 'agent:check_run' }>['data'],
): void {
  wsBroker.emitToUser(userId, { type: 'agent:check_run', threadId, data });
}

const here = import.meta.dir ?? dirname(fileURLToPath(import.meta.url));

/** The background runner: `run-cli.ts` in source, `run-cli.js` in the bundle. */
function cliPath(): string {
  const bundled = join(here, 'run-cli.js');
  return existsSync(bundled) ? bundled : join(here, 'run-cli.ts');
}

/** Starts the plan as a durable job running `run-cli`, which prints only the summary. */
async function startInBackground(
  threadId: string,
  userId: string,
  plan: CheckPlan,
  progressPath: string,
  spec: string,
  projectPath: string | null,
  secrets: readonly SecretValue[],
): Promise<AgentToolResult> {
  if (!projectPath)
    return spawnHolding(threadId, userId, plan, progressPath, spec, secrets, () => {});
  // The job runs in another process: the runner holds its `checks` place from
  // spawn to the job's end, and spawns it only once it has one.
  let place: number | null = null;
  const granted = acquireChecksPlace(projectPath, {
    onPosition: (position) => (place ??= position),
  });
  // A waiter is told its place synchronously when it joins the line: no
  // place means it got one at once.
  if (place === null) {
    const { release } = await granted;
    return spawnHolding(threadId, userId, plan, progressPath, spec, secrets, release);
  }
  void granted.then(({ release }) =>
    spawnHolding(threadId, userId, plan, progressPath, spec, secrets, release).catch((error) => {
      log.warn('Queued background check could not start', {
        namespace: NS,
        threadId,
        error: String(error),
      });
    }),
  );
  return text(
    `${plan.kind} waits for a place in the project's checks queue (${ordinal(place ?? 1)} in queue): ` +
      `it starts in the background when one frees, and I'll wake you with the summary when it finishes. ` +
      `You can end your turn now.\nprogressPath: ${progressPath}`,
  );
}

/**
 * Spawn the background job and give its `checks` place back when it ends. The
 * job takes the run over when it starts; one that never got there leaves it to
 * this process, which ends it.
 */
async function spawnHolding(
  threadId: string,
  userId: string,
  plan: CheckPlan,
  progressPath: string,
  spec: string,
  secrets: readonly SecretValue[],
  release: () => void,
): Promise<AgentToolResult> {
  try {
    const result = await spawnBackgroundJob(
      threadId,
      userId,
      plan,
      progressPath,
      spec,
      secrets,
      (jobId) => {
        void whenJobEndsLazy(jobId).then(() => {
          release();
          abandonRun(progressPath);
        });
      },
    );
    return result;
  } catch (error) {
    release();
    abandonRun(progressPath);
    throw error;
  }
}

async function whenJobEndsLazy(jobId: string): Promise<void> {
  const { whenJobEnds } = await import('../agent-job-manager.js');
  return whenJobEnds(jobId);
}

async function spawnBackgroundJob(
  threadId: string,
  userId: string,
  plan: CheckPlan,
  progressPath: string,
  spec: string,
  secrets: readonly SecretValue[],
  onSpawned: (jobId: string) => void,
): Promise<AgentToolResult> {
  const { spawnJob } = await import('../agent-job-manager.js');
  const job = await spawnJob({
    threadId,
    userId,
    command: `'${process.execPath}' '${cliPath()}' '${spec}'`,
    cwd: plan.cwd,
    label: `check ${plan.kind}`,
    // `run-cli` prints only the summary, at the end: there is no output to report meanwhile.
    checkIn: false,
    // In its environment, never in the spec: that is a file.
    env: Object.fromEntries(secrets.map(({ name, value }) => [name, value])),
  });
  onSpawned(job.id);
  return text(
    `Started ${plan.kind} in the background (job ${job.id}): ` +
      `${plan.steps.map((step) => step.command).join(' ; ')}\n` +
      `I'll wake you with the summary when it finishes. You can end your turn now.\n` +
      `progressPath: ${progressPath}`,
  );
}

/** Runs `funny_run_checks` for the thread; `signal` is the MCP request's. */
async function runChecks(
  threadId: string,
  userId: string,
  args: Args,
  signal: AbortSignal | undefined,
): Promise<AgentToolResult> {
  const where = await threadCwd(threadId);
  if (!where) return text('Could not resolve the thread working directory.', true);
  const { cwd } = where;
  const request: CheckRequest = {
    kind: args.kind,
    scope: args.scope?.length ? args.scope : undefined,
    filter: args.filter || undefined,
    command: args.command || undefined,
  };
  const planned = planCheck(cwd, request);
  if (planned.isErr()) return text(planned.error.message, true);
  const secrets = await checkSecrets(threadId, planned.value);
  const plan = { ...planned.value, notes: [...planned.value.notes, ...secrets.notes] };
  /** Whose `checks` queue the run waits in; null when it waits in none. */
  const queueOf = plan.unqueued ? null : where.projectPath;

  const runId = nanoid(10);
  const progressFile = progressPathFor(userId, runId);
  if (progressFile.isErr()) return text(progressFile.error, true);
  const progressPath = progressFile.value;
  openQueuedRun(plan, progressPath);
  const inputKey = checkInputKey(args);
  announce(userId, threadId, {
    runId,
    kind: plan.kind,
    path: progressPath,
    inputKey,
    startedAt: Date.now(),
  });
  log.info('check run started', {
    namespace: NS,
    threadId,
    kind: plan.kind,
    background: Boolean(args.background),
    tools: plan.steps.map((step) => step.tool).join(','),
  });

  if (args.background) {
    const spec = writeCheckSpec(runId, plan, progressPath);
    return startInBackground(threadId, userId, plan, progressPath, spec, queueOf, secrets.values);
  }
  let place: ChecksPlace | null = null;
  if (queueOf) {
    try {
      place = await acquireChecksPlace(queueOf, { signal });
    } catch {
      abandonRun(progressPath);
      return text(
        `${plan.kind} was cancelled while it waited for a place in the checks queue.`,
        true,
      );
    }
  }
  let result: Awaited<ReturnType<typeof runCheck>>;
  try {
    result = await runCheck(plan, {
      progressPath,
      signal,
      timeoutMs: SYNC_TIMEOUT_MS,
      secrets: secrets.values,
    });
  } finally {
    place?.release();
  }
  recordCheckRun(plan, result);
  log.info('check run finished', {
    namespace: NS,
    threadId,
    kind: plan.kind,
    exitCode: result.exitCode,
    durationMs: Math.round(result.durationMs),
    stopped: result.stopped,
  });
  const waited =
    place && place.waitedAt > 0
      ? `Waited ${Math.round(place.waitedMs / 1000)} s for a place in the project's checks queue.\n`
      : '';
  return text(waited + summarizeCheckRun(plan, result, progressPath));
}

/** The `funny_run_checks` tool, bound to one spawn's thread and user. */
export function checkToolDefinition(threadId: string, userId: string): AgentToolDefinition {
  return {
    name: 'funny_run_checks',
    description,
    schema,
    run: (args: Args, extra: AgentToolExtra | undefined) =>
      runChecks(threadId, userId, args, extra?.signal),
  };
}
