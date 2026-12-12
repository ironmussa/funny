import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { buildDesktopChildEnvs } from './env-bootstrap.js';
import type { ServerStartHooks } from './recovery.js';

export interface ProcessManagerOptions {
  binaryPath: string;
  binaryArgs?: string[];
  dataDir: string;
  port: number;
  host?: string;
  startLocalRunner: boolean;
  healthTimeoutMs?: number;
  stopTimeoutMs?: number;
  baseEnv?: NodeJS.ProcessEnv;
  extraRunnerEnv?: NodeJS.ProcessEnv;
}

const DEFAULT_HEALTH_TIMEOUT_MS = 30_000;
const DEFAULT_STOP_TIMEOUT_MS = 5_000;
const HEALTH_POLL_INTERVAL_MS = 150;

export function resolveServerBinaryPath(opts: {
  isPackaged: boolean;
  resourcesPath?: string;
  appDir: string;
  platform?: NodeJS.Platform;
}): string {
  const exeName = (opts.platform ?? process.platform) === 'win32' ? 'funny.exe' : 'funny';
  if (opts.isPackaged && opts.resourcesPath) {
    return join(opts.resourcesPath, 'server', exeName);
  }
  return join(opts.appDir, 'resources', 'server', exeName);
}

function attachOutputPipes(child: ChildProcess, onOutput: (chunk: string) => void): void {
  child.stdout?.on('data', (chunk: Buffer) => onOutput(chunk.toString('utf8')));
  child.stderr?.on('data', (chunk: Buffer) => onOutput(chunk.toString('utf8')));
}

async function waitForHealth(url: string, child: ChildProcess, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Bundled server exited before becoming ready (code=${child.exitCode}, signal=${child.signalCode}).`,
      );
    }
    try {
      const res = await fetch(`${url}/api/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (res.ok) return;
    } catch {
      // Server still booting; keep polling until deadline.
    }
    await new Promise((resolve) => setTimeout(resolve, HEALTH_POLL_INTERVAL_MS));
  }
  throw new Error(`Timed out waiting for bundled server at ${url}/api/health.`);
}

async function terminateProcess(child: ChildProcess | null, timeoutMs: number): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };

    child.once('exit', finish);
    try {
      child.kill('SIGTERM');
    } catch {
      finish();
      return;
    }

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
      finish();
    }, timeoutMs);
    timer.unref();
  });
}

export class DesktopProcessManager {
  private readonly opts: ProcessManagerOptions;
  private readonly host: string;
  private serverProc: ChildProcess | null = null;
  private runnerProc: ChildProcess | null = null;
  private stopping = false;

  constructor(opts: ProcessManagerOptions) {
    this.opts = opts;
    this.host = opts.host ?? '127.0.0.1';
  }

  isServerRunning(): boolean {
    return (
      this.serverProc !== null &&
      this.serverProc.exitCode === null &&
      this.serverProc.signalCode === null
    );
  }

  isRunnerRunning(): boolean {
    return (
      this.runnerProc !== null &&
      this.runnerProc.exitCode === null &&
      this.runnerProc.signalCode === null
    );
  }

  async start(hooks: ServerStartHooks): Promise<void> {
    if (!existsSync(this.opts.binaryPath)) {
      throw new Error(`Bundled server binary not found at ${this.opts.binaryPath}.`);
    }

    this.stopping = false;
    const { serverEnv, runnerEnv } = buildDesktopChildEnvs({
      dataDir: this.opts.dataDir,
      port: this.opts.port,
      host: this.host,
      baseEnv: this.opts.baseEnv,
      extraRunnerEnv: this.opts.extraRunnerEnv,
    });

    const args = this.opts.binaryArgs ?? [];
    const serverProc = spawn(this.opts.binaryPath, args, {
      env: serverEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.serverProc = serverProc;
    attachOutputPipes(serverProc, hooks.onOutput);

    let startupComplete = false;
    serverProc.once('exit', (code, signal) => {
      if (this.serverProc === serverProc) {
        this.serverProc = null;
      }
      if (!this.stopping && startupComplete) {
        hooks.onUnexpectedExit({ code, signal });
      }
    });

    const baseUrl = `http://${this.host}:${this.opts.port}`;
    try {
      await waitForHealth(
        baseUrl,
        serverProc,
        this.opts.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS,
      );
    } catch (error) {
      await this.stop();
      throw error;
    }

    startupComplete = true;

    if (this.opts.startLocalRunner) {
      const runnerProc = spawn(this.opts.binaryPath, args, {
        env: runnerEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      this.runnerProc = runnerProc;
      attachOutputPipes(runnerProc, hooks.onOutput);
      runnerProc.once('exit', () => {
        if (this.runnerProc === runnerProc) {
          this.runnerProc = null;
        }
      });
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const timeoutMs = this.opts.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
    const runner = this.runnerProc;
    const server = this.serverProc;
    this.runnerProc = null;
    this.serverProc = null;
    await Promise.all([terminateProcess(runner, timeoutMs), terminateProcess(server, timeoutMs)]);
  }
}
