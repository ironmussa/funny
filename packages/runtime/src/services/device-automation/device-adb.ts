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
import { existsSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

import type { EmulatorStartOptions } from '@funny/shared/emulator-controls';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024;

export interface DeviceToolError {
  code:
    | 'not-installed'
    | 'no-device'
    | 'ambiguous-device'
    | 'invalid-arguments'
    | 'stale-ref'
    | 'boot-timeout'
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

/** Cheap check: `adb` is installed and the kill switch is not set. */
export function canOfferDeviceTools(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.FUNNY_DEVICE_TOOLS === '0') return false;
  return resolveAdbBinary(env) !== null;
}

export interface RunAdbOptions {
  serial?: string;
  timeoutMs?: number;
  maxBuffer?: number;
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
      execFile(
        adb,
        fullArgs,
        {
          timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
          encoding,
        },
        (error, stdout, stderr) => {
          if (error) {
            const errText = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : stderr;
            reject(new Error(formatExecError(error, errText)));
          } else {
            resolve(stdout);
          }
        },
      );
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

/** Parse `adb devices -l` output into structured connected device records. */
export function parseAdbDevicesOutput(stdout: string): ConnectedDevice[] {
  const devices: ConnectedDevice[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('List of devices') || line.startsWith('*')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const [serial, state, ...rest] = parts;
    const kv: Record<string, string> = {};
    for (const token of rest) {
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

/** Spawn an Android AVD detached and return its process id. */
export function spawnEmulatorAvd(
  avd: string,
  options: EmulatorStartOptions = {},
): ResultAsync<{ pid: number | undefined }, DeviceToolError> {
  const emulator = resolveEmulatorBinary();
  if (!emulator) {
    return errAsync({
      code: 'not-installed',
      message: 'Android emulator binary not found in PATH or ANDROID_HOME/emulator.',
    });
  }
  const headless = options.headless ?? !hasDisplay();
  const args = ['-avd', avd, '-no-boot-anim'];
  // Without "save state" the emulator starts from its saved state but leaves it as it was.
  if (!options.saveState) args.push('-no-snapshot-save');
  if (options.coldBoot) args.push('-no-snapshot-load');
  if (headless) args.push('-no-window', '-no-audio');
  if (options.wipeData) args.push('-wipe-data');

  return ResultAsync.fromPromise(
    new Promise<{ pid: number | undefined }>((resolve, reject) => {
      const child = spawn(emulator, args, {
        detached: true,
        stdio: 'ignore',
      });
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
