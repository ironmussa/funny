import { createServer } from 'node:net';

import type { ServerRecoveryKind, ServerRecoveryState } from './ipc-channels.js';

const DEFAULT_MAX_LOG_LINES = 80;

export class LogRingBuffer {
  private readonly maxLines: number;
  private lines: string[] = [];

  constructor(maxLines: number = DEFAULT_MAX_LOG_LINES) {
    this.maxLines = maxLines;
  }

  append(chunk: string): void {
    const incoming = chunk.replace(/\r\n/g, '\n').split('\n');
    for (const line of incoming) {
      if (line.length === 0) continue;
      this.lines.push(line);
    }
    if (this.lines.length > this.maxLines) {
      this.lines = this.lines.slice(-this.maxLines);
    }
  }

  snapshot(): string[] {
    return [...this.lines];
  }

  clear(): void {
    this.lines = [];
  }
}

/**
 * Probe whether `host:port` is already occupied by another process.
 * Returns true if the port is in use (EADDRINUSE), false if free.
 */
export function checkPortInUse(host: string, port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        resolve(true);
        return;
      }
      reject(err);
    });
    server.once('listening', () => {
      server.close(() => resolve(false));
    });
    server.listen({ host, port, exclusive: true });
  });
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const RECOVERY_TITLES: Record<ServerRecoveryKind, string> = {
  'startup-failed': 'funny server failed to start',
  crashed: 'funny server stopped unexpectedly',
  'port-in-use': 'Configured server port is already in use',
};

export function renderRecoveryHtml(state: ServerRecoveryState): string {
  const title = RECOVERY_TITLES[state.kind];
  const exitDetail =
    state.kind === 'crashed'
      ? `<p class="meta">Exit code: ${escapeHtml(String(state.exitCode ?? 'none'))}${
          state.signal ? ` (signal: ${escapeHtml(state.signal)})` : ''
        }</p>`
      : '';
  const portDetail =
    state.kind === 'port-in-use' && state.port !== undefined
      ? `<p class="meta">Port ${escapeHtml(String(state.port))} on 127.0.0.1 is taken by another process. funny will not connect to it.</p>`
      : '';
  const logBody =
    state.logs.length > 0 ? escapeHtml(state.logs.join('\n')) : '(no server output captured)';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    :root { color-scheme: dark; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; background: #111216; color: #e6e7eb; display: flex; min-height: 100vh; align-items: center; justify-content: center; padding: 24px; box-sizing: border-box; }
    main { max-width: 720px; width: 100%; background: #191b22; border: 1px solid #2b2f3a; border-radius: 10px; padding: 24px; }
    h1 { margin: 0 0 8px; font-size: 20px; }
    p { margin: 8px 0; color: #b5bac7; line-height: 1.5; }
    .meta { font-size: 13px; color: #9aa0ae; }
    pre { background: #0d0e12; border: 1px solid #262a34; border-radius: 6px; padding: 12px; max-height: 280px; overflow: auto; font-size: 12px; line-height: 1.45; white-space: pre-wrap; word-break: break-word; }
    button { margin-top: 16px; background: #3b82f6; color: #fff; border: 0; border-radius: 6px; padding: 9px 16px; font-size: 14px; font-weight: 500; cursor: pointer; }
    button:disabled { opacity: 0.6; cursor: default; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(state.message)}</p>
    ${portDetail}
    ${exitDetail}
    <pre id="logs">${logBody}</pre>
    <button id="restart" type="button">Restart server</button>
  </main>
  <script>
    const btn = document.getElementById('restart');
    btn?.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Restarting...';
      try {
        await window.funnyDesktop?.server?.restart();
      } catch (err) {
        btn.disabled = false;
        btn.textContent = 'Restart server';
      }
    });
  </script>
</body>
</html>`;
}

function toRecoveryDataUrl(state: ServerRecoveryState): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(renderRecoveryHtml(state))}`;
}

export interface ServerStartHooks {
  onOutput: (chunk: string) => void;
  onUnexpectedExit: (info: { code: number | null; signal: string | null }) => void;
}

export interface RecoveryControllerDeps {
  port: number;
  host?: string;
  targetOrigin: string;
  isPortInUse?: (host: string, port: number) => Promise<boolean>;
  startServer: (hooks: ServerStartHooks) => Promise<void>;
  stopServer?: () => Promise<void>;
  loadUrl: (url: string) => Promise<void>;
}

export class ServerRecoveryController {
  private readonly deps: RecoveryControllerDeps;
  private readonly host: string;
  private readonly logs = new LogRingBuffer();
  private state: ServerRecoveryState | null = null;
  private starting = false;

  constructor(deps: RecoveryControllerDeps) {
    this.deps = deps;
    this.host = deps.host ?? '127.0.0.1';
  }

  getRecoveryState(): ServerRecoveryState | null {
    return this.state;
  }

  isRecoveryActive(): boolean {
    return this.state !== null;
  }

  async start(): Promise<boolean> {
    if (this.starting) return false;
    this.starting = true;
    this.logs.clear();

    try {
      const portProbe = this.deps.isPortInUse ?? checkPortInUse;
      const taken = await portProbe(this.host, this.deps.port);
      if (taken) {
        await this.enterRecovery({
          kind: 'port-in-use',
          message: `Cannot start the bundled server because port ${this.deps.port} is already in use.`,
          port: this.deps.port,
          logs: this.logs.snapshot(),
        });
        return false;
      }

      await this.deps.startServer({
        onOutput: (chunk) => this.logs.append(chunk),
        onUnexpectedExit: ({ code, signal }) => {
          void this.enterRecovery({
            kind: 'crashed',
            message: 'The bundled funny server exited unexpectedly.',
            exitCode: code,
            signal,
            logs: this.logs.snapshot(),
          });
        },
      });

      this.state = null;
      await this.deps.loadUrl(this.deps.targetOrigin);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.enterRecovery({
        kind: 'startup-failed',
        message,
        logs: this.logs.snapshot(),
      });
      return false;
    } finally {
      this.starting = false;
    }
  }

  async restart(): Promise<boolean> {
    if (this.deps.stopServer) {
      await this.deps.stopServer().catch(() => {});
    }
    return this.start();
  }

  private async enterRecovery(nextState: ServerRecoveryState): Promise<void> {
    this.state = nextState;
    await this.deps.loadUrl(toRecoveryDataUrl(nextState));
  }
}
