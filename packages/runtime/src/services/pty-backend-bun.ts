/**
 * @domain subdomain: Process Management
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * Bun-native PTY backend — uses Bun.spawn({ terminal }) directly in-process.
 * No child helper process needed. Available on Linux/macOS (Bun ≥ 1.3.5).
 */

import { worktreePortEnv } from '@funny/core/ports';
import { scrubSensitiveEnv } from '@funny/shared/lib/child-env';
import type { Subprocess } from 'bun';

import { log } from '../lib/logger.js';
import type { PtyBackend, PtyBackendCallbacks } from './pty-backend.js';
import { resolveShell } from './pty-shell.js';

interface PtySession {
  proc: Subprocess;
}

export class BunPtyBackend implements PtyBackend {
  readonly name = 'bun-native';
  readonly available: boolean;

  private callbacks: PtyBackendCallbacks | null = null;
  private sessions = new Map<string, PtySession>();

  constructor() {
    // Bun.spawn terminal is only available on POSIX (Linux/macOS)
    this.available = process.platform !== 'win32';
  }

  init(callbacks: PtyBackendCallbacks): void {
    this.callbacks = callbacks;
  }

  spawn(
    id: string,
    cwd: string,
    cols: number,
    rows: number,
    env: Record<string, string | undefined>,
    shell?: string,
  ): void {
    if (this.sessions.has(id)) return;
    if (!this.callbacks) return;

    const { exe, args } = resolveShell(shell, 'bun');

    try {
      const callbacks = this.callbacks;
      const sessions = this.sessions;

      const proc = Bun.spawn([exe, ...args], {
        cwd: cwd || process.cwd(),
        // pty-manager already builds `env` from buildChildEnv(); scrub again as
        // defense in depth so no caller can reintroduce runner secrets (M8).
        // The scrub drops port variables: the worktree's own go back.
        env: { ...scrubSensitiveEnv(env), ...worktreePortEnv(cwd) },
        terminal: {
          cols: cols || 80,
          rows: rows || 24,
          data(_terminal, data) {
            callbacks.onData(id, data.toString());
          },
          exit(_terminal, exitCode) {
            callbacks.onExit(id, exitCode);
            sessions.delete(id);
          },
        },
      });

      this.sessions.set(id, { proc });
      log.info('Bun native PTY spawned', { namespace: 'pty-bun', ptyId: id, shell: exe });
    } catch (err: any) {
      log.error('Failed to spawn Bun native PTY', {
        namespace: 'pty-bun',
        ptyId: id,
        error: err?.message,
      });
      this.callbacks.onError(id, err?.message ?? 'Failed to spawn terminal');
    }
  }

  write(id: string, data: string): void {
    const session = this.sessions.get(id);
    if (session) {
      try {
        // In terminal mode, proc.stdin is null — use proc.terminal.write() instead
        session.proc.terminal?.write(data);
      } catch (err: any) {
        log.error('Failed to write to Bun PTY', {
          namespace: 'pty-bun',
          ptyId: id,
          error: err?.message,
        });
      }
    }
  }

  resize(id: string, cols: number, rows: number): void {
    const session = this.sessions.get(id);
    if (session) {
      try {
        // In terminal mode, resize is on proc.terminal
        session.proc.terminal?.resize(cols, rows);
      } catch (err: any) {
        log.error('Failed to resize Bun PTY', {
          namespace: 'pty-bun',
          ptyId: id,
          error: err?.message,
        });
      }
    }
  }

  signal(id: string, sig: number): void {
    const session = this.sessions.get(id);
    if (session) {
      try {
        session.proc.kill(sig);
      } catch (err: any) {
        log.error('Failed to signal Bun PTY', {
          namespace: 'pty-bun',
          ptyId: id,
          signal: sig,
          error: err?.message,
        });
      }
    }
  }

  kill(id: string): void {
    const session = this.sessions.get(id);
    if (session) {
      this.sessions.delete(id);
      try {
        session.proc.kill();
      } catch {
        // process may already be gone
      }
    }
  }

  killAll(): void {
    for (const [_id, session] of this.sessions) {
      try {
        session.proc.kill();
      } catch {}
    }
    this.sessions.clear();
  }
}
