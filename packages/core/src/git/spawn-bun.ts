/**
 * The Bun spawn backend of `process.ts`, chosen by the `bun` condition of the
 * `#spawn` import. Its twin is `spawn-node.ts`: keep their behaviour the same.
 */
import { runAsync } from '@funny/shared/async';

import {
  DEFAULT_MAX_OUTPUT_BYTES,
  ProcessOutputTooLargeError,
  TREE_EXIT_WAIT_MS,
  commandResult,
  killGroup,
  killWindowsTree,
  processEnvFor,
  resolveTimeoutMs,
  settledWithin,
  wantsGroupEndAtExit,
  wantsProcessGroup,
  wantsTreeKill,
  type ProcessOptions,
  type ProcessResult,
  type SpawnCommand,
  type SpawnCommandSync,
} from './process-spawn.js';

/**
 * Read a ReadableStream as text, enforcing a byte cap. Calls onOverflow (to
 * kill the process) and throws ProcessOutputTooLargeError once the cap is hit,
 * avoiding unbounded Buffer.concat for huge diffs.
 */
/** Bytes read so far across every stream of one command (stdout + stderr). */
interface OutputBudget {
  used: number;
  readonly max: number;
}

async function readStreamWithCap(
  stream: ReadableStream<Uint8Array>,
  budget: OutputBudget,
  onOverflow: () => void,
  onText: (text: string) => void = () => {},
): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  // Collected and joined once: `out += text` over thousands of chunks builds
  // a rope the engine may flatten (copy) more than once.
  const parts: string[] = [];
  const append = (text: string) => {
    if (!text) return;
    parts.push(text);
    onText(text);
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      budget.used += value.byteLength;
      if (budget.used > budget.max) {
        onOverflow();
        throw new ProcessOutputTooLargeError('stream', budget.max);
      }
      append(decoder.decode(value, { stream: true }));
    }
    append(decoder.decode());
    return parts.join('');
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }
}

/** Runs a command with Bun.spawn. */
export const spawnCommand: SpawnCommand = async function spawnCommand(
  command: string,
  args: string[],
  options: ProcessOptions,
): Promise<ProcessResult> {
  const proc = Bun.spawn([command, ...args], {
    cwd: options.cwd,
    env: processEnvFor(command, options.env),
    stdout: 'pipe',
    stderr: 'pipe',
    stdin: options.stdin != null ? new Blob([options.stdin]) : undefined,
    detached: wantsProcessGroup(options),
  });
  const grouped = wantsProcessGroup(options);
  const endGroupAtExit = wantsGroupEndAtExit(options);
  const tree = wantsTreeKill(options);
  let treeKilled = false;
  const kill = () => {
    if (grouped) killGroup(proc.pid);
    else if (!tree) proc.kill();
    else if (!treeKilled && proc.exitCode === null) {
      treeKilled = true;
      killWindowsTree(proc.pid, () => proc.kill());
    }
  };
  // Settles once the command has exited and nothing holds its pipes any more.
  let drained: Promise<unknown> = proc.exited;
  // In a group, what the command left in the background dies with it: that
  // also closes the pipes those children inherited, so the reads below end.
  const exited = endGroupAtExit
    ? proc.exited.then((code) => {
        killGroup(proc.pid);
        return code;
      })
    : proc.exited;

  const timeoutMs = resolveTimeoutMs(options);
  const maxBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  try {
    // Read streams BEFORE awaiting exit to avoid race condition.
    // In Bun, once proc.exited resolves the ReadableStreams may already be
    // closed/drained, causing read failures and ECONNRESET on the HTTP side.
    // A cap of 0 disables it.
    // One budget for stdout and stderr together, like the Node path.
    const budget: OutputBudget = {
      used: 0,
      max: maxBytes > 0 ? maxBytes : Number.POSITIVE_INFINITY,
    };
    const readCapped = (stream: ReadableStream<Uint8Array>, onText?: (text: string) => void) =>
      readStreamWithCap(stream, budget, kill, onText);

    const [stdout, stderr, exitCode] = await runAsync(
      async (signal) => {
        const abort = kill;
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        try {
          const work = [
            readCapped(proc.stdout),
            readCapped(proc.stderr, options.onStderr),
            exited,
          ] as const;
          drained = Promise.allSettled(work);
          return await Promise.all(work);
        } finally {
          signal.removeEventListener('abort', abort);
        }
      },
      {
        signal: options.signal,
        timeoutMs,
        timeoutError: () =>
          new Error(`Command timed out after ${timeoutMs}ms: ${command} ${args.join(' ')}`),
      },
    );

    return commandResult(command, args, options, { stdout, stderr, exitCode });
  } finally {
    // Also covers read failures and cancellation before the async body starts.
    if (endGroupAtExit || proc.exitCode === null) kill();
    if (treeKilled) await settledWithin(drained, TREE_EXIT_WAIT_MS);
    else if (options.awaitEndOnCancel) await settledWithin(proc.exited, TREE_EXIT_WAIT_MS);
  }
};

/** Runs a command synchronously with Bun.spawnSync. */
export const spawnCommandSync: SpawnCommandSync = (command, args, options) => {
  const result = Bun.spawnSync([command, ...args], {
    cwd: options.cwd,
    env: processEnvFor(command, options.env),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return commandResult(command, args, options, {
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
    exitCode: result.exitCode,
  });
};
