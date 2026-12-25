/**
 * Temporary checkouts of a project: a detached worktree at a commit, prepared
 * as a thread's worktree is, in which a command runs away from the user's own
 * checkout. The regression proof and the automations' checks use them.
 */

import {
  createTempWorktree,
  execute,
  removeTempWorktree,
  SHELL,
  sweepTempWorktrees,
} from '@funny/core/git';
import {
  commandQueues,
  queueLimit,
  readProjectConfig,
  resolveSetupSettings,
  type PostCreateCommand,
  type QueueRelease,
} from '@funny/core/ports';

import { log } from '../lib/logger.js';

const ns = 'temp-checkouts';

/** Test runners print a lot; only the tail is kept, but the run must not be killed for it. */
const MAX_OUTPUT_BYTES = 20 * 1024 * 1024;
export const OUTPUT_TAIL = 4000;

export type RunOutcome =
  | { kind: 'exited'; exitCode: number; output: string }
  | { kind: 'timed-out'; output: string }
  | { kind: 'aborted'; output: string };

/**
 * Run `command` in `cwd` through the POSIX shell within the time left,
 * killing its process group. `SHELL` is `sh`, or Git Bash on Windows, where
 * a runner not started from Git Bash has no `sh` on its PATH.
 */
export async function runShellCommand(
  command: string,
  cwd: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<RunOutcome> {
  if (timeoutMs <= 0) return { kind: 'timed-out', output: '' };
  try {
    const result = await execute(SHELL, ['-c', command], {
      cwd,
      signal,
      timeout: timeoutMs,
      reject: false,
      maxOutputBytes: MAX_OUTPUT_BYTES,
      // A test run takes minutes: it must not hold a slot git commands need.
      skipPool: true,
      // Tests may start daemons (the PTY daemon) that would outlive the
      // run: the whole group dies when the command ends.
      killProcessGroup: true,
    });
    return {
      kind: 'exited',
      exitCode: result.exitCode,
      output: `${result.stdout}\n${result.stderr}`.slice(-OUTPUT_TAIL),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (signal.aborted) return { kind: 'aborted', output: message };
    return { kind: 'timed-out', output: message };
  }
}

/** A temporary worktree, prepared with the setup commands. */
export interface Checkout {
  path: string;
}

/** Why a checkout could not be prepared. */
export interface CheckoutRefusal {
  finding: string;
  output: string;
}

/** The temporary worktrees of one piece of work, which share its time budget. */
export class TempCheckouts {
  private readonly deadline: number;
  private readonly paths: string[] = [];

  constructor(
    private readonly projectPath: string,
    private readonly signal: AbortSignal,
    budgetMs: number,
  ) {
    this.deadline = Date.now() + budgetMs;
  }

  remaining(): number {
    return this.deadline - Date.now();
  }

  /** A temporary worktree at `sha`, not prepared yet. `label` names it in a refusal. */
  async create(
    sha: string,
    label: string,
  ): Promise<{ ok: true; checkout: Checkout } | ({ ok: false } & CheckoutRefusal)> {
    const created = await createTempWorktree(this.projectPath, sha, label);
    if (created.isErr()) {
      return {
        ok: false,
        finding: `Setup failed on the ${label}: ${created.error.message}`,
        output: '',
      };
    }
    this.paths.push(created.value);
    return { ok: true, checkout: { path: created.value } };
  }

  /** Run the setup commands in the worktree; why it failed, or null. */
  async setup(
    worktree: string,
    label: string,
    commands: PostCreateCommand[],
  ): Promise<CheckoutRefusal | null> {
    // The same project queues as worktree setups (openspec worktree-setup-queue, D4):
    // the wait counts against this work's own time budget.
    const settings = resolveSetupSettings(readProjectConfig(this.projectPath));
    for (const { cmd: command, queue } of commands) {
      let release: QueueRelease;
      try {
        release = await commandQueues.acquire({
          project: this.projectPath,
          queue,
          limit: queueLimit(settings, queue),
          signal: AbortSignal.any([
            this.signal,
            AbortSignal.timeout(Math.max(1, this.remaining())),
          ]),
        });
      } catch {
        return {
          finding: `Setup failed on the ${label}: \`${command}\` never got a place in the ${queue} queue`,
          output: '',
        };
      }
      let setup: Awaited<ReturnType<typeof runShellCommand>>;
      try {
        setup = await runShellCommand(command, worktree, this.signal, this.remaining());
      } finally {
        release();
      }
      if (setup.kind !== 'exited' || setup.exitCode !== 0) {
        const how = setup.kind === 'exited' ? `exited ${setup.exitCode}` : setup.kind;
        return {
          finding: `Setup failed on the ${label}: \`${command}\` ${how}`,
          output: setup.output,
        };
      }
    }
    return null;
  }

  async cleanup(): Promise<void> {
    for (const wt of this.paths) {
      await removeTempWorktree(this.projectPath, wt).match(
        () => {},
        () => {},
      );
    }
  }
}

/** Projects whose leftover temporary worktrees this process already removed. */
const swept = new Map<string, Promise<void>>();

/**
 * Remove the temporary worktrees a previous runner process left behind (it was
 * killed halfway), once per project, before this process makes its first one
 * there. The sweep takes every temporary worktree, so whatever makes one calls
 * this first: later calls skip it, and one in use is never removed.
 */
export function sweepLeftoverCheckouts(projectPath: string): Promise<void> {
  let pending = swept.get(projectPath);
  if (!pending) {
    pending = sweepTempWorktrees(projectPath).match(
      (removed) => {
        if (removed > 0) {
          log.info('Removed leftover temporary worktrees', { namespace: ns, projectPath, removed });
        }
      },
      (error) => {
        log.warn('Could not sweep leftover temporary worktrees', {
          namespace: ns,
          projectPath,
          error: error.message,
        });
      },
    );
    swept.set(projectPath, pending);
  }
  return pending;
}
