// Regression: on Linux and macOS kill-port asked lsof for every process with a
// socket on the port, so it also force-killed programs only connected to it.
//
// The script kills when it is imported, so it runs here as a child process, on
// ports the kernel picked and against processes these tests started.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { DEFAULT_RUNNER_PORT } from '../kill-port-target.js';

const KILL_PORT = resolve(import.meta.dir, '../kill-port.ts');

/** Listens on a port the kernel picks and prints it. */
const LISTENER = `
  const server = require('node:net').createServer((socket) => socket.on('error', () => {}));
  server.listen(0, '127.0.0.1', () => console.log(server.address().port));
`;

/** Connects to the port, prints that it did, and outlives the connection. */
const clientOf = (port: number) => `
  const socket = require('node:net').connect(${port}, '127.0.0.1');
  socket.on('connect', () => console.log('connected'));
  socket.on('error', () => {});
  setInterval(() => {}, 1000);
`;

const started: Bun.Subprocess[] = [];

afterEach(async () => {
  const children = started.splice(0);
  for (const child of children) child.kill('SIGKILL');
  await Promise.all(children.map((child) => child.exited));
});

/** Starts a process and waits for the first thing it prints. */
async function start(code: string) {
  const child = Bun.spawn([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'inherit' });
  started.push(child);
  const { value } = await child.stdout.getReader().read();
  return { child, printed: new TextDecoder().decode(value).trim() };
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
  const address = probe.address();
  await new Promise((done) => probe.close(done));
  return typeof address === 'object' && address ? address.port : 0;
}

async function runKillPort(port: number, hostRunnerPort = '') {
  // Without a usable argument the script falls back to the developer's runner.
  if (!Number.isInteger(port) || port <= 0 || port === DEFAULT_RUNNER_PORT) {
    throw new Error(`Refusing to run kill-port on port ${port}`);
  }
  const child = Bun.spawn([process.execPath, KILL_PORT, String(port)], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      RUNNER_PORT: String(port),
      FUNNY_HOST_RUNNER_PORT: hostRunnerPort,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  started.push(child);
  const [output, errors] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode: await child.exited, output, errors };
}

/** Whether the process is still running a moment after the script ended. */
function isAlive(child: Bun.Subprocess): Promise<boolean> {
  return Promise.race([child.exited.then(() => false), Bun.sleep(300).then(() => true)]);
}

describe.skipIf(process.platform === 'win32')('kill-port', () => {
  test('kills the process listening on the port, not one connected to it', async () => {
    // Without lsof the script finds nothing to kill: fail with the reason.
    expect(Bun.which('lsof')).not.toBeNull();
    const server = await start(LISTENER);
    const port = Number(server.printed);
    const client = await start(clientOf(port));
    expect(client.printed).toBe('connected');

    const { exitCode } = await runKillPort(port);

    expect(exitCode).toBe(0);
    expect(await isAlive(server.child)).toBe(false);
    expect(await isAlive(client.child)).toBe(true);
  });

  test('regression: refuses the port of the runner the command runs on, and kills nothing', async () => {
    // An agent's `npm run dev` in packages/runtime killed the runner it lived on.
    const runner = await start(LISTENER);

    const { exitCode, errors } = await runKillPort(Number(runner.printed), runner.printed);

    expect(exitCode).toBe(1);
    expect(errors).toContain('belongs to the funny runner this command runs on');
    expect(await isAlive(runner.child)).toBe(true);
  });

  test('frees another port for a command of a runner, as a dev instance needs', async () => {
    const other = await start(LISTENER);
    const port = Number(other.printed);

    const { exitCode } = await runKillPort(port, String(port + 1));

    expect(exitCode).toBe(0);
    expect(await isAlive(other.child)).toBe(false);
  });

  test('kills nothing and ends at once when the port is free', async () => {
    const nearby = await start(LISTENER);
    const port = await freePort();

    const startedAt = performance.now();
    const { exitCode, output } = await runKillPort(port);

    expect(exitCode).toBe(0);
    // Far below the 10 s the script waits for a busy port.
    expect(performance.now() - startedAt).toBeLessThan(5_000);
    expect(output).toContain(`Port ${port} is free`);
    expect(output).not.toContain('Killing');
    expect(await isAlive(nearby.child)).toBe(true);
  });
});

test('regression: a runner started without kill-port refuses its host runner port too', async () => {
  // The port is shared (`reusePort`): it would start and take over the connection.
  const dataDir = mkdtempSync(join(tmpdir(), 'funny-host-runner-'));
  const port = String(await freePort());
  const child = Bun.spawn([process.execPath, resolve(import.meta.dir, '../index.ts')], {
    env: {
      ...process.env,
      RUNNER_PORT: port,
      FUNNY_HOST_RUNNER_PORT: port,
      FUNNY_DATA_DIR: dataDir,
      // Nothing listens there: a runner that did start would reach no server.
      TEAM_SERVER_URL: 'http://127.0.0.1:9',
    },
    stdout: 'ignore',
    stderr: 'pipe',
  });
  started.push(child);
  try {
    expect(await new Response(child.stderr).text()).toContain(`Port ${port} belongs to`);
    expect(await child.exited).toBe(1);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 20_000);
