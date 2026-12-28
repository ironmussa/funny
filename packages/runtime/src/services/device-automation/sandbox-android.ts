/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 * @domain depends: device-adb
 *
 * The Android of an `android` sandbox (openspec sandbox-variants): one device,
 * started with the machine and never by the agent. It boots about 20 seconds
 * after the machine, so the first tool call may have to wait for it.
 */

import { SANDBOX_VARIANT_ENV, sandboxVariantHas } from '@funny/shared/sandbox-variant';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { isSandboxRunner } from '../sandbox-runner.js';
import type { DeviceToolError, listConnectedDevices, runAdb } from './device-adb.js';

const ADB_ADDRESS = '127.0.0.1:5555';
/** adb lists the machine's Android under either name. */
const OWN_SERIALS = new Set(['emulator-5554', ADB_ADDRESS]);
const BOOT_TIMEOUT_MS = 90_000;
const POLL_MS = 2_000;

interface AndroidAdb {
  listConnectedDevices: typeof listConnectedDevices;
  runAdb: typeof runAdb;
}

/** True on the runner of an `android` sandbox: the server names the variant in its env file. */
export function isAndroidSandbox(env: NodeJS.ProcessEnv = process.env): boolean {
  return sandboxVariantHas(env[SANDBOX_VARIANT_ENV], 'android');
}

/** Whether this runner may connect a phone: a sandbox's Android is fixed, and it reaches no phone. */
export function canConnectPhone(): boolean {
  return !isSandboxRunner() && !isAndroidSandbox();
}

/** The machine's own Android when adb has it online. */
async function onlineSerial(deps: AndroidAdb): Promise<string | null> {
  const devices = (await deps.listConnectedDevices()).unwrapOr([]);
  return devices.find((d) => d.state === 'device' && OWN_SERIALS.has(d.serial))?.serial ?? null;
}

async function bootedSerial(deps: AndroidAdb): Promise<string | null> {
  let serial = await onlineSerial(deps);
  if (!serial) {
    // adb may not have found it by itself; harmless while Android is still starting.
    await deps.runAdb(['connect', ADB_ADDRESS], { timeoutMs: 5_000 });
    serial = await onlineSerial(deps);
  }
  if (!serial) return null;
  const booted = await deps.runAdb(['shell', 'getprop', 'sys.boot_completed'], {
    serial,
    timeoutMs: 5_000,
  });
  return booted.isOk() && booted.value.trim() === '1' ? serial : null;
}

/** The serial of the sandbox's Android, once it has booted. */
export function waitForSandboxAndroid(
  deps: AndroidAdb,
  { timeoutMs = BOOT_TIMEOUT_MS, pollMs = POLL_MS } = {},
): ResultAsync<string, DeviceToolError> {
  const poll = async () => {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const serial = await bootedSerial(deps);
      if (serial || Date.now() + pollMs > deadline) return serial;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  };
  return ResultAsync.fromSafePromise(poll()).andThen((serial) =>
    serial
      ? okAsync(serial)
      : errAsync<string, DeviceToolError>({
          code: 'boot-timeout',
          message: `The Android of this sandbox did not boot within ${Math.round(timeoutMs / 1000)} s. Check \`systemctl status instabox-android\`.`,
        }),
  );
}
