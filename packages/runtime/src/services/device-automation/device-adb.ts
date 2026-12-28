/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * Low-level Android SDK (`adb` and `emulator`) runner for `funny_device`.
 * Always invokes binaries with argument arrays (`execFile` / `spawn`, never a
 * shell) and resolves tools from `PATH` or `$ANDROID_HOME` / `$ANDROID_SDK_ROOT`
 * / `~/Android/Sdk`.
 */

import { execFile, spawn } from 'child_process';
import { closeSync, existsSync, openSync, readdirSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

import type { EmulatorStartOptions } from '@funny/shared/emulator-controls';
import {
  type PhoneProblem,
  type PhoneProblemKind,
  phoneTransport,
} from '@funny/shared/phone-connect';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { hasXcode } from './ios-xcode.js';

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024;

export interface DeviceToolError {
  code:
    | 'not-installed'
    | 'no-device'
    | 'ambiguous-device'
    | 'device-in-use'
    | 'invalid-arguments'
    | 'stale-ref'
    | 'boot-timeout'
    | 'engine-unavailable'
    | 'command-failed';
  message: string;
}

export interface ConnectedDevice {
  serial: string;
  state: string;
  model?: string;
  product?: string;
  device?: string;
  transportId?: string;
  isEmulator: boolean;
  /** A phone's own serial, the same by USB and by Wi-Fi (`known-phones.ts` adds it). */
  hardwareId?: string;
}

function sdkRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots = [
    env.ANDROID_HOME,
    env.ANDROID_SDK_ROOT,
    join(homedir(), 'Android', 'Sdk'),
    join(homedir(), 'Library', 'Android', 'sdk'),
  ].filter((p): p is string => Boolean(p));
  return [...new Set(roots)];
}

function findInPath(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const pathEnv = env.PATH ?? '';
  const sep = process.platform === 'win32' ? ';' : ':';
  const suffix = process.platform === 'win32' ? '.exe' : '';
  for (const dir of pathEnv.split(sep)) {
    if (!dir) continue;
    const candidate = join(dir, `${name}${suffix}`);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function resolveAdbBinary(env: NodeJS.ProcessEnv = process.env): string | null {
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const fromPath = findInPath('adb', env);
  if (fromPath) return fromPath;
  for (const root of sdkRoots(env)) {
    const candidate = join(root, 'platform-tools', `adb${suffix}`);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function resolveEmulatorBinary(env: NodeJS.ProcessEnv = process.env): string | null {
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const fromPath = findInPath('emulator', env);
  if (fromPath) return fromPath;
  for (const root of sdkRoots(env)) {
    const candidate = join(root, 'emulator', `emulator${suffix}`);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Cheap check: `adb` or, on a Mac, Xcode is installed, and the kill switch is not set. */
export function canOfferDeviceTools(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.FUNNY_DEVICE_TOOLS === '0') return false;
  return resolveAdbBinary(env) !== null || hasXcode(env);
}

export interface RunAdbOptions {
  serial?: string;
  timeoutMs?: number;
  maxBuffer?: number;
  /**
   * A secret adb reads from its standard input, so it is not in the process
   * list. It is taken out of the error's text too.
   */
  secretInput?: string;
  /** Ends the running `adb` when aborted. */
  signal?: AbortSignal;
}

function formatExecError(error: Error | string, stderr?: string): string {
  const detail = stderr?.trim();
  if (detail) return detail.slice(0, 600);
  if (error instanceof Error) return error.message.slice(0, 600);
  return error.slice(0, 600);
}

function execAdbRaw(
  args: string[],
  options: RunAdbOptions,
  encoding: 'utf8' | 'buffer',
): ResultAsync<string | Buffer, DeviceToolError> {
  const adb = resolveAdbBinary();
  if (!adb) {
    return errAsync({
      code: 'not-installed',
      message: 'Android platform-tools (adb) not found in PATH or ANDROID_HOME.',
    });
  }
  const fullArgs = options.serial ? ['-s', options.serial, ...args] : args;
  return ResultAsync.fromPromise(
    new Promise<string | Buffer>((resolve, reject) => {
      const child = execFile(
        adb,
        fullArgs,
        {
          timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
          encoding,
          signal: options.signal,
        },
        (error, stdout, stderr) => {
          if (error) {
            const errText = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : stderr;
            const message = formatExecError(error, errText);
            const secret = options.secretInput;
            reject(new Error(secret ? message.replaceAll(secret, '[secret]') : message));
          } else {
            resolve(stdout);
          }
        },
      );
      if (options.secretInput !== undefined) {
        // adb may exit before it reads it; its own answer says why.
        child.stdin?.on('error', () => {});
        child.stdin?.end(`${options.secretInput}\n`);
      }
    }),
    (error): DeviceToolError => ({
      code: 'command-failed',
      message: error instanceof Error ? error.message : String(error),
    }),
  );
}

export function runAdb(
  args: string[],
  options: RunAdbOptions = {},
): ResultAsync<string, DeviceToolError> {
  return execAdbRaw(args, options, 'utf8').map((out) =>
    Buffer.isBuffer(out) ? out.toString('utf8') : out,
  );
}

export function runAdbBinary(
  args: string[],
  options: RunAdbOptions = {},
): ResultAsync<Buffer, DeviceToolError> {
  return execAdbRaw(args, options, 'buffer').map((out) =>
    Buffer.isBuffer(out) ? out : Buffer.from(out),
  );
}

/** `<serial> <state> [key:value …]`; a serial or a state may hold spaces. */
const DEVICE_LINE =
  /^(\S.*?)\s+(no permissions|unauthorized|authorizing|connecting|offline|device|bootloader|recovery|rescue|sideload|host|detached|unknown)(?=\s|;|$)(.*)$/;

/** Parse `adb devices -l` output into structured connected device records. */
export function parseAdbDevicesOutput(stdout: string): ConnectedDevice[] {
  const devices: ConnectedDevice[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('List of devices') || line.startsWith('*')) continue;
    // A state this list does not know yet is one word.
    const match = DEVICE_LINE.exec(line) ?? /^(\S+)\s+(\S+)(.*)$/.exec(line);
    if (!match) continue;
    const [, serial = '', state = '', rest = ''] = match;
    const kv: Record<string, string> = {};
    for (const token of rest.split(/\s+/)) {
      const idx = token.indexOf(':');
      if (idx > 0) kv[token.slice(0, idx)] = token.slice(idx + 1);
    }
    devices.push({
      serial,
      state,
      model: kv.model,
      product: kv.product,
      device: kv.device,
      transportId: kv.transport_id,
      isEmulator: serial.startsWith('emulator-'),
    });
  }
  return devices;
}

function problemOf(state: string): PhoneProblemKind | null {
  switch (state) {
    case 'device':
    // On its way to another state within a second or two: nothing to fix yet.
    case 'authorizing':
    case 'connecting':
      return null;
    case 'unauthorized':
    case 'offline':
      return state;
    case 'no permissions':
      return 'no-permissions';
    default:
      return 'other';
  }
}

/** The phones adb sees and cannot use, with why. An emulator that boots is not one. */
export function phoneProblems(devices: readonly ConnectedDevice[]): PhoneProblem[] {
  return devices.flatMap(({ serial, state, isEmulator }) => {
    const problem = isEmulator ? null : problemOf(state);
    return problem ? [{ serial, transport: phoneTransport(serial), problem }] : [];
  });
}

export function listConnectedDevices(): ResultAsync<ConnectedDevice[], DeviceToolError> {
  return runAdb(['devices', '-l']).map(parseAdbDevicesOutput);
}

export function listAvds(): ResultAsync<string[], DeviceToolError> {
  const emulator = resolveEmulatorBinary();
  if (!emulator) return okAsync([]);
  return ResultAsync.fromPromise(
    new Promise<string[]>((resolve, reject) => {
      execFile(emulator, ['-list-avds'], { timeout: 10_000, encoding: 'utf8' }, (err, stdout) => {
        if (err) reject(err);
        else {
          resolve(
            stdout
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter(Boolean),
          );
        }
      });
    }),
    (error): DeviceToolError => ({
      code: 'command-failed',
      message: `Failed to list AVDs: ${formatExecError(error instanceof Error ? error : String(error))}`,
    }),
  );
}

function hasDisplay(env: NodeJS.ProcessEnv = process.env): boolean {
  if (process.platform !== 'linux') return true;
  return Boolean(env.WAYLAND_DISPLAY || env.DISPLAY);
}

/** How funny runs an emulator for an agent (openspec `device-emulator-queue`, D4). */
export interface AgentEmulator {
  /** Its console port, which names its serial (`emulator-<port>`) before it boots. */
  port: number;
  /** The file its output goes to, read when it exits by itself. */
  logFile: string;
}

/** A GPU the emulator can render on without a window. */
function hasRenderDevice(): boolean {
  if (process.platform !== 'linux') return false;
  try {
    return readdirSync('/dev/dri').some((name) => name.startsWith('renderD'));
  } catch {
    return false;
  }
}

/**
 * The emulator's arguments. An agent's emulator is a read-only instance: it
 * starts from the AVD as the user left it and writes nothing back, so several
 * run on one AVD. Without a window it renders on the machine's GPU, since the
 * software renderer crashes on some games.
 */
export function emulatorArgs(
  avd: string,
  options: EmulatorStartOptions,
  machine: { display: boolean; gpu: boolean },
  agent?: Pick<AgentEmulator, 'port'>,
): string[] {
  const headless = options.headless ?? !machine.display;
  const args = ['-avd', avd, '-no-boot-anim'];
  if (agent) args.push('-read-only', '-port', String(agent.port));
  // Without "save state" the emulator starts from its saved state but leaves it as it was.
  if (!options.saveState) args.push('-no-snapshot-save');
  if (options.coldBoot) args.push('-no-snapshot-load');
  if (headless) args.push('-no-window', '-no-audio');
  if (headless && machine.gpu) args.push('-gpu', 'host');
  if (options.wipeData) args.push('-wipe-data');
  return args;
}

/** Spawn an Android AVD detached and return its process id. */
export function spawnEmulatorAvd(
  avd: string,
  options: EmulatorStartOptions = {},
  agent?: AgentEmulator,
): ResultAsync<{ pid: number | undefined }, DeviceToolError> {
  const emulator = resolveEmulatorBinary();
  if (!emulator) {
    return errAsync({
      code: 'not-installed',
      message: 'Android emulator binary not found in PATH or ANDROID_HOME/emulator.',
    });
  }
  const machine = { display: hasDisplay(), gpu: hasRenderDevice() };
  const args = emulatorArgs(avd, options, machine, agent);

  return ResultAsync.fromPromise(
    new Promise<{ pid: number | undefined }>((resolve, reject) => {
      // A file, not a pipe: the emulator outlives this runner.
      const logFd = agent ? openSync(agent.logFile, 'w', 0o600) : null;
      const output = logFd ?? 'ignore';
      const child = spawn(emulator, args, {
        detached: true,
        stdio: ['ignore', output, output],
      });
      if (logFd !== null) closeSync(logFd);
      child.once('error', reject);
      child.unref();
      resolve({ pid: child.pid });
    }),
    (error): DeviceToolError => ({
      code: 'command-failed',
      message: `Failed to launch emulator "${avd}": ${formatExecError(error instanceof Error ? error : String(error))}`,
    }),
  );
}

export function stopEmulatorDevice(serial: string): ResultAsync<string, DeviceToolError> {
  if (!serial.startsWith('emulator-')) {
    return errAsync({
      code: 'invalid-arguments',
      message: `Refusing to stop "${serial}": only emulator-* devices can be stopped via device_stop.`,
    });
  }
  return runAdb(['emu', 'kill'], { serial });
}
