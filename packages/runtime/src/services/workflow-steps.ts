/**
 * @domain subdomain: Pipeline
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * The steps a workflow run of the server does in its thread's checkout:
 * commands, commits, pushes and pull requests (openspec durable-workflow-runs,
 * D5). A step has a key. Asking for a key again returns the same step, so a
 * server that restarted reads the result of what it had started. The runner
 * keeps them in memory: after its restart a key is unknown, and the server
 * reports that its outcome is.
 *
 * Unlike `factory-steps`, several run at once on a thread: a workflow may have
 * parallel steps.
 */

import { resolve } from 'node:path';

import { gitRead, invalidateCheckout } from '@funny/core/git';
import { worktreePortEnv } from '@funny/core/ports';
import {
  WORKFLOW_COMMAND_TIMEOUT_MS,
  type WorkflowStepAction,
  type WorkflowStepAnswer,
  type WorkflowStepResult,
} from '@funny/shared/contracts/workflow-steps';
import type { ActionResult } from '@funny/workflows/compiler';

import { log } from '../lib/logger.js';
import { recordedOutput, runShell, secretValues } from './factory-steps.js';
import { stage } from './git-service.js';
import { RuntimeActionProvider } from './pipeline-adapter.js';

const ns = 'workflow-steps';
/** A finished step waits this long for a server that was away. */
const KEEP_FINISHED_MS = 24 * 60 * 60_000;

/** The thread a step works for. */
export interface StepThread {
  id: string;
  projectId: string;
  userId: string;
  /** Its checkout. */
  cwd: string;
}

interface WorkflowStep {
  controller: AbortController;
  result?: WorkflowStepResult;
}

const steps = new Map<string, WorkflowStep>();

const idOf = (threadId: string, key: string) => `${threadId}\u0000${key}`;

const answerOf = (step: WorkflowStep): WorkflowStepAnswer =>
  step.result ? { state: 'done', result: step.result } : { state: 'running' };

/** Start the step of `key`, or answer with the one already started. */
export function startWorkflowStep(
  thread: StepThread,
  key: string,
  action: WorkflowStepAction,
): WorkflowStepAnswer {
  const id = idOf(thread.id, key);
  const known = steps.get(id);
  if (known) return answerOf(known);

  const step: WorkflowStep = { controller: new AbortController() };
  steps.set(id, step);
  const about = { namespace: ns, threadId: thread.id, key, kind: action.kind };
  log.info('Workflow step started', about);
  void perform(thread, action, step.controller.signal)
    .catch((error): WorkflowStepResult => ({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }))
    .then((result) => {
      step.result = result;
      setTimeout(() => steps.delete(id), KEEP_FINISHED_MS).unref?.();
      log.info('Workflow step ended', { ...about, ok: result.ok });
    });
  return answerOf(step);
}

export function getWorkflowStep(threadId: string, key: string): WorkflowStepAnswer | null {
  const step = steps.get(idOf(threadId, key));
  return step ? answerOf(step) : null;
}

/** Stop a step. A command ends with everything it started; git ends what it is doing. */
export function stopWorkflowStep(threadId: string, key: string): boolean {
  const step = steps.get(idOf(threadId, key));
  if (!step) return false;
  step.controller.abort();
  return true;
}

async function perform(
  thread: StepThread,
  action: WorkflowStepAction,
  signal: AbortSignal,
): Promise<WorkflowStepResult> {
  if (action.kind === 'command') return command(thread, action, signal);
  const { cwd } = thread;
  const git = new RuntimeActionProvider({
    threadId: thread.id,
    projectId: thread.projectId,
    userId: thread.userId,
  });
  if (action.kind === 'commit') {
    const staged = action.files
      ? await stage(thread.id, thread.userId, cwd, action.files)
      : undefined;
    if (staged?.isErr()) return { ok: false, error: staged.error.message };
    const { again, ...commit } = action;
    const result = stepResult(await git.gitCommit({ ...commit, cwd }));
    return again && !result.ok ? ((await madeCommit(cwd, action.message)) ?? result) : result;
  }
  if (action.kind === 'push') return stepResult(await git.gitPush({ cwd }));
  const { again, ...pullRequest } = action;
  const result = stepResult(await git.createPr({ ...pullRequest, cwd }));
  return again && !result.ok ? (openedPullRequest(result.error) ?? result) : result;
}

/**
 * The commit an earlier start of the step made, when its result was lost with
 * the runner: nothing is staged and the last commit has the step's message.
 */
async function madeCommit(cwd: string, message: string): Promise<WorkflowStepResult | undefined> {
  const staged = await gitRead(['diff', '--cached', '--quiet'], { cwd, reject: false });
  if (staged.exitCode !== 0) return undefined;
  const last = await gitRead(['log', '-1', '--format=%H%n%s'], { cwd, reject: false });
  const [sha, subject] = last.stdout.trim().split('\n');
  if (!sha || subject !== message.trim().split('\n')[0]?.trim()) return undefined;
  return { ok: true, output: 'This step had already made its commit', sha };
}

/** The open pull request of the branch, which `gh pr create` names when it refuses a second one. */
function openedPullRequest(error: string | undefined): WorkflowStepResult | undefined {
  const url = /already exists:\s*(https:\/\/\S+\/pull\/\d+)/.exec(error ?? '')?.[1];
  return url === undefined ? undefined : { ok: true, output: url };
}

function stepResult({ ok, output, error, metadata }: ActionResult): WorkflowStepResult {
  const sha = metadata?.sha;
  return { ok, output, error, sha: sha === undefined ? undefined : String(sha) };
}

async function command(
  thread: StepThread,
  action: Extract<WorkflowStepAction, { kind: 'command' }>,
  signal: AbortSignal,
): Promise<WorkflowStepResult> {
  const cwd = resolve(thread.cwd, action.cwd ?? '.');
  const run = await runShell(
    // A script of several lines stops at its first failure.
    `set -e\n${action.command}`,
    cwd,
    signal,
    action.timeoutMs ?? WORKFLOW_COMMAND_TIMEOUT_MS,
    { ...worktreePortEnv(thread.cwd), FUNNY_THREAD_ID: thread.id },
  );
  invalidateCheckout(thread.cwd);
  // A command that was cut has no output: `stderr` says how it was cut.
  if (run.outcome === 'stopped') return { ok: false, error: 'The command was stopped' };
  if (run.outcome === 'timed-out') return { ok: false, error: 'The command took too long' };
  const output = recordedOutput(
    [run.stdout, run.stderr].filter(Boolean).join('\n').trim(),
    secretValues(process.env),
  );
  if (run.outcome === 'passed') return { ok: true, output };
  const reason = `The command exited ${run.exitCode}`;
  return { ok: false, output, error: output ? `${reason}:\n${output}` : reason };
}
