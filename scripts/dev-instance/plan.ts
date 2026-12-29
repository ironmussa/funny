/**
 * The plan of an isolated dev instance (`bun run dev:instance`): its ports, its
 * data directory and the environment its server, runner and client start with.
 * Pure, so the rules that keep an instance off the main funny are tested here.
 *
 * An instance must never share anything stateful with the main dev funny (the
 * one `bun run dev` starts from the main checkout's `.env`): not a port (the
 * runner's `kill-port` kills whatever holds its port), not the data directory
 * (database, auth secret, keyring, PTY daemon socket), not a PostgreSQL
 * database.
 */

export type Env = Record<string, string | undefined>;

export interface InstancePorts {
  server: number;
  runner: number;
  client: number;
  grpc: number;
}

export type PortRole = keyof InstancePorts;

const PORT_ROLES: readonly PortRole[] = ['server', 'runner', 'client', 'grpc'];

/** Variables read from a `.env` file. */
export type EnvFileValues = ReturnType<typeof parseEnvFile>;

/** The complete environment an instance's processes start with. */
export type InstanceEnv = ReturnType<typeof planInstanceEnv>;

/** Where each role starts looking for a free port: away from the defaults of the main funny. */
export const INSTANCE_BASE_PORTS: InstancePorts = {
  server: 5010,
  runner: 3010,
  client: 5180,
  grpc: 50060,
};

/** The ports funny uses when its `.env` names none. */
const DEFAULT_PORTS = [3001, 3003, 5173, 50051];

/** Variables of the main `.env` that hold a port of the main funny. */
const PORT_VARS = ['PORT', 'RUNNER_PORT', 'VITE_PORT', 'VITE_SERVER_PORT', 'RUNNER_GRPC_PORT'];

/**
 * Ports an instance must never take: the main funny's (from its `.env`) and
 * funny's defaults.
 */
export function reservedPorts(mainEnv: Env): Set<number> {
  const reserved = new Set(DEFAULT_PORTS);
  for (const name of PORT_VARS) {
    const port = Number(mainEnv[name]);
    if (Number.isInteger(port) && port > 0) reserved.add(port);
  }
  return reserved;
}

/** The roles whose port is reserved (empty: the plan is safe). */
export function reservedPortClashes(ports: InstancePorts, reserved: Set<number>): PortRole[] {
  return PORT_ROLES.filter((role) => reserved.has(ports[role]));
}

/** An instance name usable as a directory name: lowercase letters, digits, `-`, `_`, `.`. */
export function instanceName(raw: string): string {
  const name = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|-+$/g, '');
  if (!name) throw new Error(`"${raw}" is not a usable instance name`);
  return name;
}

/**
 * Parses a `.env` file the way the dev scripts read it: `KEY=VALUE` lines, an
 * optional `export `, comments and blank lines ignored, one level of matching
 * quotes removed. A later line wins.
 */
export function parseEnvFile(content: string) {
  const env = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2];
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '');
    }
    env.set(match[1], value);
  }
  return Object.fromEntries(env);
}

/**
 * Inherited variables an instance must not take from the shell that starts it:
 * a funny agent's shell carries its own thread's `FUNNY_*` and runner settings,
 * and Claude Code's markers make a nested `claude` refuse to start.
 */
function isLeakedFromCaller(name: string): boolean {
  return (
    name.startsWith('FUNNY_') ||
    name.startsWith('RUNNER_') ||
    name.startsWith('VITE_') ||
    name.startsWith('DB_') ||
    name.startsWith('CLAUDE_CODE_') ||
    [
      'CLAUDECODE',
      'PORT',
      'HOST',
      'CLIENT_PORT',
      'TEAM_SERVER_URL',
      'BETTER_AUTH_BASE_URL',
      'CORS_ORIGIN',
      'DEV_PUBLIC_URL',
      'DATABASE_URL',
    ].includes(name)
  );
}

/** Variables of the main `.env` that would point an instance at the main funny's state. */
const DROPPED_FROM_BASE = [
  'DATABASE_URL',
  'DB_HOST',
  'DB_USER',
  'DB_PASSWORD',
  'DB_PORT',
  'DB_NAME',
  'FUNNY_CENTRAL_DATA_DIR',
  'CORS_ORIGIN',
  'DEV_PUBLIC_URL',
];

export interface InstanceEnvInput {
  name: string;
  /** The environment of the process that starts the instance (PATH, HOME, …). */
  inherited: Env;
  /** The main checkout's `.env`, then the worktree's own `.env` over it. */
  base: Env;
  ports: InstancePorts;
  dataDir: string;
  /** The HTTPS origin of the proxy in front of the client, when there is one. */
  publicUrl?: string;
}

/**
 * What changes when the browser reaches the instance through a proxy that ends
 * TLS (a Railway domain) and forwards plain HTTP to the client's port.
 */
function publicUrlEnv(publicUrl: string) {
  return {
    // An https base URL is also what makes the session cookie Secure.
    BETTER_AUTH_BASE_URL: publicUrl,
    CORS_ORIGIN: publicUrl,
    // Vite tells the server that requests for this host came over https.
    DEV_PUBLIC_URL: publicUrl,
    // The proxy speaks plain HTTP to Vite, whatever the .env says.
    VITE_HTTPS: 'false',
    // The runner's loopback address is not reachable from a remote browser:
    // without it, media goes through the server.
    RUNNER_PUBLIC_MEDIA_URL: '',
  };
}

/**
 * The environment the instance's three processes start with. The instance's
 * values win over the `.env` files, which win over the caller's environment
 * (Bun and Vite both let a process variable win over an env file).
 */
export function planInstanceEnv({
  name: instance,
  inherited,
  base,
  ports,
  dataDir,
  publicUrl,
}: InstanceEnvInput) {
  const env = new Map<string, string>();
  for (const [name, value] of Object.entries(inherited)) {
    if (value !== undefined && !isLeakedFromCaller(name)) env.set(name, value);
  }
  for (const [name, value] of Object.entries(base)) {
    if (value !== undefined && !DROPPED_FROM_BASE.includes(name)) env.set(name, value);
  }

  const serverUrl = `http://127.0.0.1:${ports.server}`;
  const own = {
    // Its own Abbacchio channels (telemetryChannel in @funny/shared).
    FUNNY_INSTANCE: instance,
    VITE_FUNNY_INSTANCE: instance,
    FUNNY_DATA_DIR: dataDir,
    DB_MODE: 'sqlite',
    PORT: String(ports.server),
    VITE_SERVER_PORT: String(ports.server),
    VITE_PORT: String(ports.client),
    VITE_CACHE_DIR: `${dataDir}/vite-cache`,
    CLIENT_PORT: String(ports.client),
    RUNNER_PORT: String(ports.runner),
    RUNNER_GRPC_HOST: '127.0.0.1',
    RUNNER_GRPC_PORT: String(ports.grpc),
    RUNNER_GRPC_ENDPOINT: `127.0.0.1:${ports.grpc}`,
    TEAM_SERVER_URL: serverUrl,
    FUNNY_SERVER_URL: serverUrl,
    BETTER_AUTH_BASE_URL: `http://localhost:${ports.server}`,
    RUNNER_PUBLIC_MEDIA_URL: `http://127.0.0.1:${ports.runner}`,
  };
  for (const [name, value] of Object.entries(own)) env.set(name, value);
  // The instance's runner links itself to the account the server creates, as the
  // main dev funny's does when its .env names one: no code to approve.
  if (!env.get('FUNNY_LOOPBACK_RUNNER_USERNAME')) {
    env.set('FUNNY_LOOPBACK_RUNNER_USERNAME', env.get('ADMIN_USERNAME') || 'admin');
  }
  if (publicUrl) {
    for (const [name, value] of Object.entries(publicUrlEnv(publicUrl))) env.set(name, value);
  }
  return Object.fromEntries(env);
}

/** What `instance.env` keeps about an instance between starts. */
export interface InstanceRecord {
  name: string;
  checkout: string;
  ports: InstancePorts;
}

const RECORD_PORT_VARS: Record<PortRole, string> = {
  server: 'SERVER_PORT',
  runner: 'RUNNER_PORT',
  client: 'CLIENT_PORT',
  grpc: 'GRPC_PORT',
};

export function formatInstanceRecord(record: InstanceRecord): string {
  const lines = [
    '# Written by scripts/dev-instance.ts; delete it to choose new ports.',
    `NAME=${record.name}`,
    `CHECKOUT="${record.checkout}"`,
    ...PORT_ROLES.map((role) => `${RECORD_PORT_VARS[role]}=${record.ports[role]}`),
  ];
  return `${lines.join('\n')}\n`;
}

/** The record in `instance.env`, or null when it is incomplete. */
export function parseInstanceRecord(content: string): InstanceRecord | null {
  const values = parseEnvFile(content);
  const port = (role: PortRole) => {
    const value = Number(values[RECORD_PORT_VARS[role]]);
    return Number.isInteger(value) && value > 0 && value <= 65535 ? value : null;
  };
  const [server, runner, client, grpc] = PORT_ROLES.map(port);
  if (!values.NAME || !values.CHECKOUT || !server || !runner || !client || !grpc) return null;
  return { name: values.NAME, checkout: values.CHECKOUT, ports: { server, runner, client, grpc } };
}

/** The URL the browser opens for the instance on this machine. */
export function clientUrl(env: Env, ports: InstancePorts): string {
  const https = env.VITE_HTTPS === 'true' || env.VITE_HTTPS === '1';
  return `${https ? 'https' : 'http'}://localhost:${ports.client}`;
}

export interface CliArgs {
  name?: string;
  publicUrl?: string;
  print: boolean;
}

/** The origin of `--public-url`: https and nothing after the host. */
export function publicOrigin(raw: string): string {
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (url?.protocol !== 'https:' || url.href !== `${url.origin}/`) {
    throw new Error(
      `--public-url needs an https origin like https://dev.example.com, not "${raw}"`,
    );
  }
  return url.origin;
}

/** `--name`, `--public-url` (each `--x <value>` or `--x=<value>`) and `--print`; anything else is refused. */
export function parseCliArgs(argv: readonly string[]): CliArgs {
  const out: CliArgs = { print: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--print') out.print = true;
    else if (arg === '--name' && argv[i + 1]) out.name = argv[++i];
    else if (arg.startsWith('--name=')) out.name = arg.slice('--name='.length);
    else if (arg === '--public-url' && argv[i + 1]) out.publicUrl = publicOrigin(argv[++i]);
    else if (arg.startsWith('--public-url='))
      out.publicUrl = publicOrigin(arg.slice('--public-url='.length));
    else throw new Error(`unknown or incomplete argument: ${arg}`);
  }
  return out;
}

/** Why a recorded instance cannot start from `checkout` (null: it can). */
export function ownershipProblem(
  name: string,
  checkout: string,
  previous: InstanceRecord | null,
): string | null {
  if (!previous || previous.checkout === checkout) return null;
  return `instance "${name}" belongs to ${previous.checkout}; pick another name with --name`;
}

/** Why the instance's ports cannot be used (null: they can). */
export function portsProblem(
  ports: InstancePorts,
  reserved: Set<number>,
  busy: readonly PortRole[],
): string | null {
  const clashes = reservedPortClashes(ports, reserved);
  if (clashes.length > 0) {
    return `ports of ${clashes.join(', ')} belong to the main funny; delete this instance's instance.env`;
  }
  if (busy.length === 0) return null;
  const list = busy.map((role) => `${role} ${ports[role]}`).join(', ');
  return (
    `ports of this instance are in use (${list}): it is probably running already. ` +
    'Stop it first, or delete its instance.env to choose new ports.'
  );
}

export interface StartupInfo {
  name: string;
  /** The client on this machine. */
  url: string;
  publicUrl?: string;
  ports: InstancePorts;
  dataDir: string;
  newDatabase: boolean;
  env: Env;
}

/** What the launcher prints before it starts the processes. */
export function startupLines(info: StartupInfo): string[] {
  const { ports } = info;
  const lines = [
    `${info.name}: ${info.publicUrl ?? info.url}`,
    ...(info.publicUrl ? [`the proxy must forward to ${info.url}`] : []),
    `server ${ports.server}, runner ${ports.runner}, grpc ${ports.grpc}, data ${info.dataDir}`,
    `Abbacchio channels: funny-{server,runtime,client}-${info.name}`,
  ];
  if (info.newDatabase) {
    // The server takes ADMIN_PASSWORD only if it passes the password policy.
    lines.push(
      `new database: log in as ${info.env.ADMIN_USERNAME || 'admin'} with ` +
        `${info.dataDir}/admin-password.txt once the server writes it` +
        (info.env.ADMIN_PASSWORD ? ', or ADMIN_PASSWORD from .env if it has none' : ''),
    );
  }
  return lines;
}
