/** A terminal restored from its saved screen behaves like one just opened. */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { rmSync } from 'node:fs';

import { waitFor } from '@funny/test-kit';

import * as telemetry from '../../lib/telemetry.js';
import { HeadlessPtyBackend } from '../../services/pty-backend-headless.js';
import { worktreeWithPorts } from '../helpers/worktree-ports.js';

/** `accountWrite` emits its totals once per this many writes. */
const WRITES_PER_FLUSH = 1000;

describe.skipIf(process.platform === 'win32')('a restored headless terminal', () => {
  let backend: HeadlessPtyBackend;
  let output: string;

  beforeEach(() => {
    output = '';
    backend = new HeadlessPtyBackend();
    backend.init({
      onData: (_id, data) => {
        output += data;
      },
      onExit: () => {},
      onError: () => {},
    });
  });
  afterEach(() => backend.killAll());

  test("shows the saved screen, with the worktree's ports and no runner secret", async () => {
    const made = worktreeWithPorts([{ groupName: 'web', port: 4174, envVars: ['PORT'] }]);
    const before = { PORT: process.env.PORT, RUNNER_AUTH_SECRET: process.env.RUNNER_AUTH_SECRET };
    process.env.PORT = '5002';
    process.env.RUNNER_AUTH_SECRET = 'runner-secret';
    try {
      backend.reattach('t1', '', 80, 24, 'saved screen\r\n', made.worktree);
      backend.write('t1', 'echo "port=<$PORT> secret=<$RUNNER_AUTH_SECRET>"\n');
      await waitFor(() => expect(output).toMatch(/port=<\d*> secret=<[\w-]*>/), {
        timeout: 10_000,
      });
      expect(output).toContain('port=<4174> secret=<>');
      expect(backend.capturePane('t1')).toContain('saved screen');
    } finally {
      for (const [name, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      backend.killAll();
      rmSync(made.root, { recursive: true, force: true });
    }
  });

  test('counts its output in the write metrics, without the saved screen', () => {
    // The kernel joins a shell's writes as it likes, so the chunks are sent by
    // hand to the handler the backend gave its shell.
    const handle = new Bun.Terminal({});
    let send: (chunk: string) => void = () => {};
    const spawn = spyOn(Bun, 'spawn').mockImplementation(
      (_cmd: unknown, options?: { terminal?: Bun.TerminalOptions | Bun.Terminal }) => {
        const terminal = options?.terminal;
        if (!terminal || !('data' in terminal)) throw new Error('no terminal options');
        send = (chunk) => terminal.data?.(handle, Buffer.from(chunk));
        const subprocess: Partial<ReturnType<typeof Bun.spawn>> = { kill: () => {} };
        // SAFETY: the backend only kills the subprocess in this test.
        return subprocess as ReturnType<typeof Bun.spawn>;
      },
    );
    const metric = spyOn(telemetry, 'metric').mockImplementation(() => {});
    try {
      // The totals are shared by the whole module: start from a flush.
      backend.reattach('align', '', 80, 24);
      for (let i = 0; i < WRITES_PER_FLUSH && metric.mock.calls.length === 0; i++) send('x');
      metric.mockClear();

      backend.reattach('t1', '', 80, 24, 'saved screen');
      for (let i = 0; i < WRITES_PER_FLUSH; i++) send('abc');

      expect(metric.mock.calls.map(([name, value]) => [name, value])).toEqual([
        ['pty.write.bytes', 3 * WRITES_PER_FLUSH],
        ['pty.write.count', WRITES_PER_FLUSH],
      ]);
    } finally {
      metric.mockRestore();
      spawn.mockRestore();
      handle.close();
    }
  });
});
