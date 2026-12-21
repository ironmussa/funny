/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The Android emulator's console: a text protocol on 127.0.0.1:<port>, where
 * `<port>` is the number in the serial (`emulator-5554`). Each command is
 * answered by its output lines and then `OK`, or by `KO: <why>`. The console
 * asks for the token in `~/.emulator_console_auth_token` first.
 *
 * Live touch keeps one console open per device (`device-touch.ts`); the panel's
 * controls open one per action (`emulator-controls.ts`). The emulator takes
 * several connections at once.
 */

import { readFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** A command that has not answered by then broke its channel. */
const COMMAND_TIMEOUT_MS = 3_000;

/** A connection that runs one line at a time and resolves when it ran. */
export interface LineChannel {
  run(line: string): Promise<void>;
  close(): void;
  readonly closed: boolean;
}

/** The console, which also hands back what a command printed. */
export interface EmulatorConsole extends LineChannel {
  /** Runs `line` and resolves with the lines it printed before `OK`. */
  query(line: string, timeoutMs?: number): Promise<string[]>;
}

interface LineWaiter {
  push(chunk: string): void;
  next(): Promise<string>;
}

/** Lines of text as they arrive on a byte stream, handed to whoever waits first. */
export function lineWaiter(): LineWaiter {
  let buffer = '';
  const waiting: Array<(line: string) => void> = [];
  const lines: string[] = [];
  return {
    push(chunk: string) {
      buffer += chunk;
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        const next = waiting.shift();
        if (next) next(line);
        else lines.push(line);
        index = buffer.indexOf('\n');
      }
    },
    next(): Promise<string> {
      const line = lines.shift();
      if (line !== undefined) return Promise.resolve(line);
      return new Promise((resolve) => waiting.push(resolve));
    },
  };
}

export function withTimeout<T>(
  promise: Promise<T>,
  what: string,
  timeoutMs = COMMAND_TIMEOUT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not answer`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** The token the emulator asks for, or '' when the file is missing (the console then asks none). */
async function consoleAuthToken(): Promise<string> {
  try {
    return (await readFile(join(homedir(), '.emulator_console_auth_token'), 'utf8')).trim();
  } catch {
    return '';
  }
}

/** The output of the last command, up to its answer: a line `OK`, or `KO: <why>`. */
async function consoleAnswer(waiter: LineWaiter): Promise<string[]> {
  const output: string[] = [];
  for (;;) {
    const line = await waiter.next();
    const trimmed = line.trim();
    if (trimmed === 'OK') return output;
    if (trimmed.startsWith('KO')) throw new Error(`emulator console: ${trimmed}`);
    output.push(line);
  }
}

/** The console port of an emulator's serial (`emulator-5554` → 5554), or null for a phone. */
export function emulatorConsolePort(serial: string): number | null {
  const match = /^emulator-(\d+)$/.exec(serial);
  return match ? Number(match[1]) : null;
}

/** The emulator's console on `port`, signed in. */
export async function openEmulatorConsole(port: number): Promise<EmulatorConsole> {
  const socket = connect(port, '127.0.0.1');
  socket.setNoDelay(true);
  const waiter = lineWaiter();
  let closed = false;
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => waiter.push(chunk));
  socket.on('close', () => {
    closed = true;
  });
  socket.on('error', () => {
    closed = true;
  });
  const channel: EmulatorConsole = {
    get closed() {
      return closed;
    },
    async query(line, timeoutMs) {
      if (closed) throw new Error('emulator console is closed');
      socket.write(`${line}\r\n`);
      return withTimeout(consoleAnswer(waiter), 'emulator console', timeoutMs);
    },
    async run(line) {
      await channel.query(line);
    },
    close() {
      closed = true;
      socket.destroy();
    },
  };
  try {
    await withTimeout(
      new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('error', reject);
      }),
      'emulator console',
    );
    // The banner ends with OK; it says when the console wants the token.
    await withTimeout(consoleAnswer(waiter), 'emulator console');
    const token = await consoleAuthToken();
    if (token) await channel.run(`auth ${token}`);
    return channel;
  } catch (error) {
    channel.close();
    throw error;
  }
}
