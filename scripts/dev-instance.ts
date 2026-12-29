/**
 * Starts an isolated dev funny (server, runner and client) next to the main one:
 *
 *   bun run dev:instance                 # named after the checkout's folder
 *   bun run dev:instance --name review   # an explicit name
 *   bun run dev:instance --print         # show the plan, start nothing
 *   bun run dev:instance --public-url https://dev.example.com
 *                                        # opened through an HTTPS proxy (Railway)
 *
 * Each instance has its own ports and data directory (`~/.funny-dev/<name>`,
 * or `$FUNNY_DEV_INSTANCES_DIR/<name>`): its own SQLite database, auth secret,
 * keyring and PTY daemon. Ports are chosen once and kept in `instance.env`, so
 * a restart opens the same URL. It refuses a port of the main funny (read from
 * the main checkout's `.env`), because the runner kills whatever holds its port.
 *
 * `--public-url` is the origin of a proxy that ends TLS and forwards plain HTTP
 * to the client's port. Whoever opens it can run commands on this machine, and
 * Vite serves the checkout's files: put access control in front of it.
 *
 * A clone without a `.env` works too: the instance makes its own runner secret,
 * and its runner links itself to the instance's admin.
 *
 * Agents start it with `funny_run_command` and `service: true`, never with `&`.
 * Stopping this process stops the three.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

import {
  INSTANCE_BASE_PORTS,
  clientUrl,
  formatInstanceRecord,
  instanceName,
  ownershipProblem,
  parseCliArgs,
  parseEnvFile,
  parseInstanceRecord,
  planInstanceEnv,
  portsProblem,
  reservedPorts,
  startupLines,
  type EnvFileValues,
  type InstanceEnv,
  type InstancePorts,
  type InstanceRecord,
  type PortRole,
} from './dev-instance/plan';
import { ensureRunnerSecret } from './dev-instance/runner-secret';

const INSTANCE_FILE = 'instance.env';
const PORT_SCAN = 200;

const COMMANDS = [
  { label: 'server', cwd: 'packages/server', cmd: ['bun', '--watch', 'src/index.ts'] },
  { label: 'runner', cwd: 'packages/runtime', cmd: ['bun', 'src/dev-watch.ts'] },
  // Vite 8 refuses a second dev server of the same project (its command lock);
  // the instance runs on its own ports, so it bypasses that check.
  {
    label: 'client',
    cwd: 'packages/client',
    cmd: ['npx', 'vite', '--strictPort', '--bypass-lock'],
  },
];

function git(args: string[], cwd: string): string {
  const proc = Bun.spawnSync(['git', ...args], { cwd });
  if (proc.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${proc.stderr}`);
  return proc.stdout.toString().trim();
}

function readEnvFile(path: string): EnvFileValues {
  return existsSync(path) ? parseEnvFile(readFileSync(path, 'utf-8')) : {};
}

function isPortFree(port: number): Promise<boolean> {
  return new Promise((done) => {
    const server = createServer();
    server.unref();
    server.on('error', () => done(false));
    // Bind every interface: the server and Vite listen on HOST=0.0.0.0.
    server.listen(port, '0.0.0.0', () => server.close(() => done(true)));
  });
}

async function freePort(base: number, taken: Set<number>): Promise<number> {
  for (let port = base; port < base + PORT_SCAN; port++) {
    if (!taken.has(port) && (await isPortFree(port))) return port;
  }
  throw new Error(`no free port in ${base}..${base + PORT_SCAN - 1}`);
}

function readRecord(dir: string): InstanceRecord | null {
  const path = join(dir, INSTANCE_FILE);
  return existsSync(path) ? parseInstanceRecord(readFileSync(path, 'utf-8')) : null;
}

/** Ports recorded by the other instances, so two never pick the same one. */
function portsOfOtherInstances(root: string, name: string): number[] {
  const others = existsSync(root) ? readdirSync(root).filter((entry) => entry !== name) : [];
  return others.flatMap((entry) => Object.values(readRecord(join(root, entry))?.ports ?? {}));
}

async function allocatePorts(taken: Set<number>): Promise<InstancePorts> {
  const pick = async (base: number) => {
    const port = await freePort(base, taken);
    taken.add(port);
    return port;
  };
  return {
    server: await pick(INSTANCE_BASE_PORTS.server),
    runner: await pick(INSTANCE_BASE_PORTS.runner),
    client: await pick(INSTANCE_BASE_PORTS.client),
    grpc: await pick(INSTANCE_BASE_PORTS.grpc),
  };
}

async function busyRoles(ports: InstancePorts): Promise<PortRole[]> {
  const roles = Object.keys(INSTANCE_BASE_PORTS).filter((role): role is PortRole => role in ports);
  const free = await Promise.all(roles.map((role) => isPortFree(ports[role])));
  return roles.filter((_, i) => !free[i]);
}

function failIf(problem: string | null): void {
  if (problem) throw new Error(problem);
}

/** Runs the three processes, prefixing their output; the first to exit stops the rest. */
async function runAll(checkout: string, env: InstanceEnv): Promise<number> {
  const children = COMMANDS.map(({ label, cwd, cmd }) => {
    const child = Bun.spawn(cmd, {
      cwd: resolve(checkout, cwd),
      env,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    void prefixLines(child.stdout, label, process.stdout);
    void prefixLines(child.stderr, label, process.stderr);
    return { label, child };
  });

  let stopping = false;
  const stopAll = (reason: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[dev-instance] stopping (${reason})`);
    for (const { child } of children) child.kill('SIGTERM');
    setTimeout(() => children.forEach(({ child }) => child.kill('SIGKILL')), 5000).unref();
  };
  process.on('SIGINT', () => stopAll('SIGINT'));
  process.on('SIGTERM', () => stopAll('SIGTERM'));

  const first = await Promise.race(
    children.map(({ label, child }) => child.exited.then((code) => ({ label, code }))),
  );
  stopAll(`${first.label} exited with code ${first.code}`);
  await Promise.all(children.map(({ child }) => child.exited));
  return first.code === 0 ? 0 : 1;
}

async function prefixLines(
  stream: ReadableStream<Uint8Array>,
  label: string,
  out: NodeJS.WriteStream,
): Promise<void> {
  const decoder = new TextDecoder();
  let pending = '';
  const flush = (lines: string[]) => lines.forEach((line) => out.write(`[${label}] ${line}\n`));
  for await (const chunk of stream) {
    const lines = (pending + decoder.decode(chunk, { stream: true })).split('\n');
    pending = lines.pop() ?? '';
    flush(lines);
  }
  flush(pending ? [pending] : []);
}

/** The checkout, its `.env` values (main checkout's first) and where instances live. */
function locate() {
  const checkout = git(['rev-parse', '--show-toplevel'], process.cwd());
  const mainCheckout = dirname(
    git(['rev-parse', '--path-format=absolute', '--git-common-dir'], checkout),
  );
  const mainEnv = readEnvFile(join(mainCheckout, '.env'));
  const ownEnv = checkout === mainCheckout ? {} : readEnvFile(join(checkout, '.env'));
  const configuredRoot = process.env.FUNNY_DEV_INSTANCES_DIR;
  const root = configuredRoot ? resolve(configuredRoot) : join(homedir(), '.funny-dev');
  return { checkout, mainEnv, base: { ...mainEnv, ...ownEnv }, root };
}

async function main(): Promise<number> {
  const args = parseCliArgs(process.argv.slice(2));
  const { checkout, mainEnv, base, root } = locate();
  const name = instanceName(args.name ?? basename(checkout));
  const dataDir = join(root, name);
  const previous = readRecord(dataDir);
  failIf(ownershipProblem(name, checkout, previous));

  const reserved = reservedPorts(mainEnv);
  const taken = new Set([...reserved, ...portsOfOtherInstances(root, name)]);
  const ports = previous?.ports ?? (await allocatePorts(taken));
  failIf(portsProblem(ports, reserved, previous ? await busyRoles(ports) : []));

  const { publicUrl } = args;
  const env = planInstanceEnv({
    name,
    inherited: process.env,
    base,
    ports,
    dataDir,
    publicUrl,
  });
  const url = clientUrl(env, ports);
  if (args.print) {
    console.log(JSON.stringify({ name, checkout, dataDir, url, publicUrl, ports }, null, 2));
    return 0;
  }

  const newDatabase = !existsSync(join(dataDir, 'data.db'));
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, INSTANCE_FILE), formatInstanceRecord({ name, checkout, ports }));
  for (const line of startupLines({ name, url, publicUrl, ports, dataDir, newDatabase, env })) {
    console.log(`[dev-instance] ${line}`);
  }
  const RUNNER_AUTH_SECRET = env.RUNNER_AUTH_SECRET || ensureRunnerSecret(dataDir);
  return runAll(checkout, { ...env, RUNNER_AUTH_SECRET });
}

try {
  process.exit(await main());
} catch (err) {
  console.error(`[dev-instance] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
