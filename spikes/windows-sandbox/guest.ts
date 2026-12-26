/**
 * The part of the Windows sandbox trial that runs ON the Windows machine, with
 * Bun (run.ts uploads it and starts it). Uses only
 * Bun and Node built-ins: the checkout may not be installed yet.
 *
 *   bun guest.ts <check> <checkout> <result.json> [seconds the runner must stay connected]
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [check = '', checkout = '', resultFile = '', hold = '120'] = process.argv.slice(2);
const RUNNER_UP = 'Runner gRPC session activated';
const RUNNER_DOWN = 'Runner gRPC session disconnected';
const STARTUP_MS = 120_000;
const HOLD_MS = Number(hold) * 1000;

function run(command: string, args: string[], cwd?: string) {
  const done = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 60_000 });
  return {
    code: done.status,
    out: `${done.stdout ?? ''}${done.stderr ?? ''}${done.error?.message ?? ''}`.trim(),
  };
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Opens Notepad and asks agent-desktop for the windows, its tree and a capture. */
async function desktop() {
  const bin = join(checkout, 'packages/runtime/node_modules/agent-desktop/bin');
  const hoisted = join(checkout, 'node_modules/agent-desktop/bin');
  const exe = join(existsSync(bin) ? bin : hoisted, 'agent-desktop-win32-x64.exe');
  const session = run('powershell', ['-NoProfile', '-Command', '(Get-Process -Id $PID).SessionId']);
  const notepad = spawn('notepad.exe', [], { detached: true, stdio: 'ignore' });
  notepad.on('error', () => {});
  await sleep(6_000);
  const windows = run(exe, ['list-windows']);
  const tree = run(exe, ['snapshot', '--app', 'Notepad']);
  const shot = `${resultFile}.png`;
  const capture = run(exe, ['screenshot', '--app', 'Notepad', shot]);
  run('taskkill', ['/IM', 'notepad.exe', '/F']);
  return {
    ok: /notepad/i.test(windows.out) && windows.code === 0 && tree.code === 0,
    session: session.out,
    windows: windows.out.slice(0, 1500),
    tree: tree.out.slice(0, 1500),
    captured: existsSync(shot),
    capture: capture.out.slice(0, 400),
  };
}

/** One of funny's two processes, with its output in `log`. */
function start(cwd: string, env: NodeJS.ProcessEnv, log: string): ChildProcess {
  const child = spawn(process.execPath, ['src/index.ts'], {
    cwd: join(checkout, cwd),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', (chunk) => appendFileSync(log, chunk));
  }
  child.on('error', (error) => appendFileSync(log, String(error)));
  return child;
}

/** funny's own server and runner on this machine: the runner connects and stays connected. */
async function runner() {
  const dataDir = `${resultFile}.data`;
  const logs = { server: `${resultFile}.server.log`, runner: `${resultFile}.runner.log` };
  mkdirSync(dataDir, { recursive: true });
  for (const log of Object.values(logs)) writeFileSync(log, '');
  const env = {
    ...process.env,
    FUNNY_DATA_DIR: dataDir,
    DB_MODE: 'sqlite',
    PORT: '3901',
    RUNNER_PORT: '3903',
    RUNNER_GRPC_HOST: '127.0.0.1',
    RUNNER_GRPC_PORT: '3904',
    RUNNER_GRPC_ENDPOINT: '127.0.0.1:3904',
    TEAM_SERVER_URL: 'http://127.0.0.1:3901',
    FUNNY_SERVER_URL: 'http://127.0.0.1:3901',
    BETTER_AUTH_BASE_URL: 'http://localhost:3901',
    // Lets the runner of this machine register without an invite.
    FUNNY_LOOPBACK_RUNNER_USERNAME: 'admin',
    RUNNER_AUTH_SECRET: crypto.randomUUID() + crypto.randomUUID(),
  };
  const began = Date.now();
  const children = [start('packages/server', env, logs.server)];
  await sleep(8_000);
  children.push(start('packages/runtime', env, logs.runner));

  const log = () => readFileSync(logs.runner, 'utf8');
  while (!log().includes(RUNNER_UP) && Date.now() - began < STARTUP_MS) await sleep(1_000);
  const connectedAfterMs = log().includes(RUNNER_UP) ? Date.now() - began : null;
  if (connectedAfterMs !== null) await sleep(HOLD_MS);
  const dropped = log().includes(RUNNER_DOWN);
  const alive = children.every((child) => child.exitCode === null);
  for (const child of children) child.kill();
  const ok = connectedAfterMs !== null && !dropped && alive;
  return {
    ok,
    connectedAfterMs,
    heldMs: connectedAfterMs === null ? 0 : HOLD_MS,
    dropped,
    alive,
    serverLog: ok ? undefined : readFileSync(logs.server, 'utf8').slice(-2500),
    runnerLog: ok ? undefined : log().slice(-2500),
  };
}

/** What Bun and git make of a POSIX path such as the one the server stores per thread. */
function paths() {
  const dir = '/home/funny-trial/project';
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'from-bun.txt'), 'bun\n');
  run('git', ['init', '-q'], dir);
  return {
    ok: true,
    bun: resolve(dir),
    git: run('git', ['rev-parse', '--show-toplevel'], dir).out,
    gitStatus: run('git', ['status', '--porcelain', '-uall'], dir).out,
  };
}

async function checked() {
  if (check === 'desktop') return desktop();
  if (check === 'runner') return runner();
  if (check === 'paths') return paths();
  throw new Error(`unknown check: ${check}`);
}

const result = await checked().catch((error) => ({ ok: false, error: String(error) }));
writeFileSync(resultFile, JSON.stringify(result, null, 2));
process.exit(0);
