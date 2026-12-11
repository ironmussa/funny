/**
 * The Node spawn backend of `process.ts`: what Node, vitest and scriptc builds
 * use (the `scriptc` and `default` conditions of the `#spawn` import). Its twin
 * is `spawn-bun.ts`: keep their behaviour the same.
 */
import { spawn, spawnSync } from 'node:child_process';

import { waitFor } from '@funny/shared/async';

import {
  DEFAULT_MAX_OUTPUT_BYTES,
  ProcessExecutionError,
  ProcessOutputTooLargeError,
  commandResult,
  killGroup,
  killWindowsTree,
  processEnvFor,
  resolveTimeoutMs,
  wantsGroupEndAtExit,
  wantsProcessGroup,
  wantsTreeKill,
  type ProcessOptions,
  type ProcessResult,
  type SpawnCommand,
  type SpawnCommandSync,
} from './process-spawn.js';

/** Runs a command with child_process.spawn. */
export const spawnCommand: SpawnCommand = async function spawnCommand(
  command: string,
  args: string[],
  options: ProcessOptions,
): Promise<ProcessResult> {
  const timeoutMs = resolveTimeoutMs(options);
  const maxBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const grouped = wantsProcessGroup(options);

  return waitFor(
    (resolve, reject) => {
      const proc = spawn(command, args, {
        cwd: options.cwd,
        env: processEnvFor(command, options.env),
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: grouped,
      });
      const kill = () => {
        if (grouped) killGroup(proc.pid);
        else if (wantsTreeKill(options)) killWindowsTree(proc.pid, () => proc.kill());
        else proc.kill();
      };
      // Kill what the command left behind as soon as it exits, so the pipes
      // its background children hold close and 'close' fires.
      if (wantsGroupEndAtExit(options)) proc.on('exit', () => killGroup(proc.pid));

      // Every stdio slot is a pipe, so the streams exist; scriptc's Node types
      // do not narrow them from the stdio tuple, hence the optional chaining.
      if (options.stdin != null) proc.stdin?.write(options.stdin);
      proc.stdin?.end();

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let totalBytes = 0;
      let overflowed = false;
      const onChunk = (chunk: Buffer, chunks: Buffer[]) => {
        if (overflowed) return;
        chunks.push(chunk);
        totalBytes += chunk.byteLength;
        if (maxBytes > 0 && totalBytes > maxBytes) {
          overflowed = true;
          kill();
          reject(new ProcessOutputTooLargeError(`${command} ${args.join(' ')}`, maxBytes));
        }
      };
      proc.stdout?.on('data', (chunk: Buffer) => onChunk(chunk, stdoutChunks));
      const stderrDecoder = new TextDecoder();
      proc.stderr?.on('data', (chunk: Buffer) => {
        onChunk(chunk, stderrChunks);
        if (!overflowed && options.onStderr) {
          const text = stderrDecoder.decode(chunk, { stream: true });
          if (text) options.onStderr(text);
        }
      });

      proc.on('close', (code) => {
        if (overflowed) return;
        const stdout = Buffer.concat(stdoutChunks).toString();
        const stderr = Buffer.concat(stderrChunks).toString();
        const exitCode = code ?? 1;

        const shouldReject = options.reject ?? true;
        if (shouldReject && exitCode !== 0) {
          const reason = stderr.trim() || stdout.trim();
          reject(
            new ProcessExecutionError(
              reason || `Command failed: ${command} ${args.join(' ')}`,
              exitCode,
              stdout,
              stderr,
              `${command} ${args.join(' ')}`,
            ),
          );
          return;
        }

        resolve({ stdout, stderr, exitCode });
      });

      proc.on('error', (err) => {
        reject(err);
      });
      return () => {
        if (wantsGroupEndAtExit(options) || (proc.exitCode === null && !proc.killed)) kill();
      };
    },
    {
      signal: options.signal,
      timeoutMs,
      timeoutError: () =>
        new Error(`Command timed out after ${timeoutMs}ms: ${command} ${args.join(' ')}`),
    },
  );
};

/** Runs a command synchronously with child_process.spawnSync. */
export const spawnCommandSync: SpawnCommandSync = (command, args, options) => {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: processEnvFor(command, options.env),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return commandResult(command, args, options, {
    stdout: result.stdout?.toString() ?? '',
    stderr: result.stderr?.toString() ?? '',
    exitCode: result.status ?? 1,
  });
};
