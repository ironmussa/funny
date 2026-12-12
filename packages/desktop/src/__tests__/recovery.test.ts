import { describe, expect, test } from 'bun:test';
import { createServer, type AddressInfo } from 'node:net';

import {
  LogRingBuffer,
  ServerRecoveryController,
  checkPortInUse,
  renderRecoveryHtml,
} from '../recovery.js';

function listenOnEphemeralPort(): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, () => {
      const addr = server.address() as AddressInfo;
      resolve({
        port: addr.port,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });
}

describe('LogRingBuffer', () => {
  test('retains only the last N non-empty lines', () => {
    const buf = new LogRingBuffer(3);
    buf.append('line 1\nline 2\r\n\nline 3\nline 4\n');
    expect(buf.snapshot()).toEqual(['line 2', 'line 3', 'line 4']);
  });
});

describe('renderRecoveryHtml', () => {
  test('escapes HTML in logs and error messages and renders restart button', () => {
    const html = renderRecoveryHtml({
      kind: 'crashed',
      message: 'Failed with <script>alert(1)</script>',
      exitCode: 1,
      signal: null,
      logs: ['stderr: <img onerror=alert(1)>'],
    });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;img onerror=alert(1)&gt;');
    expect(html).toContain('Restart server');
  });
});

describe('ServerRecoveryController', () => {
  test('reports port conflict and refuses to load the client when port is already in use', async () => {
    const occupant = await listenOnEphemeralPort();
    try {
      const loadedUrls: string[] = [];
      let startCalled = false;

      const controller = new ServerRecoveryController({
        port: occupant.port,
        targetOrigin: `http://127.0.0.1:${occupant.port}`,
        isPortInUse: checkPortInUse,
        startServer: async () => {
          startCalled = true;
        },
        loadUrl: async (url) => {
          loadedUrls.push(url);
        },
      });

      const ok = await controller.start();
      expect(ok).toBe(false);
      expect(startCalled).toBe(false);
      expect(controller.isRecoveryActive()).toBe(true);
      expect(controller.getRecoveryState()?.kind).toBe('port-in-use');
      expect(controller.getRecoveryState()?.port).toBe(occupant.port);
      expect(loadedUrls).toHaveLength(1);
      expect(loadedUrls[0]).toStartWith('data:text/html;charset=utf-8,');
      expect(loadedUrls[0]).not.toContain(`http://127.0.0.1:${occupant.port}`);
    } finally {
      await occupant.close();
    }
  });

  test('shows startup failure with captured output and recovers on restart', async () => {
    const loadedUrls: string[] = [];
    let attempt = 0;

    const controller = new ServerRecoveryController({
      port: 3001,
      targetOrigin: 'http://127.0.0.1:3001',
      isPortInUse: async () => false,
      startServer: async ({ onOutput }) => {
        attempt += 1;
        if (attempt === 1) {
          onOutput('booting...\n');
          onOutput('Error: database locked\n');
          throw new Error('Server exited before becoming ready');
        }
      },
      loadUrl: async (url) => {
        loadedUrls.push(url);
      },
    });

    expect(await controller.start()).toBe(false);
    expect(controller.getRecoveryState()).toEqual({
      kind: 'startup-failed',
      message: 'Server exited before becoming ready',
      logs: ['booting...', 'Error: database locked'],
    });
    expect(loadedUrls[0]).toStartWith('data:text/html;charset=utf-8,');

    expect(await controller.restart()).toBe(true);
    expect(controller.isRecoveryActive()).toBe(false);
    expect(loadedUrls[1]).toBe('http://127.0.0.1:3001');
  });

  test('shows crash recovery screen with last output when server exits unexpectedly', async () => {
    const loadedUrls: string[] = [];
    let triggerCrash: ((info: { code: number | null; signal: string | null }) => void) | null =
      null;
    let emitLog: ((chunk: string) => void) | null = null;

    const controller = new ServerRecoveryController({
      port: 3001,
      targetOrigin: 'http://127.0.0.1:3001',
      isPortInUse: async () => false,
      startServer: async ({ onOutput, onUnexpectedExit }) => {
        emitLog = onOutput;
        triggerCrash = onUnexpectedExit;
      },
      loadUrl: async (url) => {
        loadedUrls.push(url);
      },
    });

    expect(await controller.start()).toBe(true);
    expect(loadedUrls[0]).toBe('http://127.0.0.1:3001');

    emitLog!('fatal: out of memory\n');
    triggerCrash!({ code: 137, signal: 'SIGKILL' });
    // Allow microtask for enterRecovery to settle.
    await Promise.resolve();

    expect(controller.isRecoveryActive()).toBe(true);
    expect(controller.getRecoveryState()).toEqual({
      kind: 'crashed',
      message: 'The bundled funny server exited unexpectedly.',
      exitCode: 137,
      signal: 'SIGKILL',
      logs: ['fatal: out of memory'],
    });
    expect(loadedUrls[1]).toStartWith('data:text/html;charset=utf-8,');
  });
});
