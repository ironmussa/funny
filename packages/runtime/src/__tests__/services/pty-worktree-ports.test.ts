/**
 * A terminal opened in a worktree has the worktree's ports (openspec
 * `agent-ports`). The in-process backends scrub the environment a second
 * time, which would take them out again.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';

import { waitFor } from '@funny/test-kit';

import { BunPtyBackend } from '../../services/pty-backend-bun.js';
import { HeadlessPtyBackend } from '../../services/pty-backend-headless.js';
import { worktreeWithPorts } from '../helpers/worktree-ports.js';

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe.skipIf(process.platform === 'win32')('a terminal in a worktree', () => {
  test.each([
    ['bun', () => new BunPtyBackend()],
    ['headless', () => new HeadlessPtyBackend()],
  ] as const)('%s: gets its ports, not the ones it was handed', async (_name, create) => {
    const made = worktreeWithPorts([{ groupName: 'web', port: 4174, envVars: ['PORT'] }]);
    root = made.root;
    const backend = create();
    let output = '';
    backend.init({
      onData: (_id, data) => {
        output += data;
      },
      onExit: () => {},
      onError: () => {},
    });
    backend.spawn('t1', made.worktree, 80, 24, { ...process.env, PORT: '5002' });
    try {
      backend.write('t1', 'echo "port=<$PORT>"\n');
      await waitFor(() => expect(output).toMatch(/port=<\d*>/), { timeout: 10_000 });
      expect(output).toContain('port=<4174>');
    } finally {
      backend.kill('t1');
    }
  });
});
