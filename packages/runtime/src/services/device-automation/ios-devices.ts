/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 * @domain depends: ios-simctl, ios-engine, ios-xcode
 *
 * The iOS devices beside the Android ones (openspec `ios-devices`, D1): on a Mac
 * with Xcode, `withIosDevices` adds the simulators that run and the iPhones that
 * are connected to what adb lists. Anywhere else it changes nothing.
 */

import { isIosSimulator, type IosSimulator } from '@funny/shared/ios-device';
import { err, errAsync, ok, type Result, ResultAsync } from 'neverthrow';

import { log } from '../../lib/logger.js';
import type { ConnectedDevice, DeviceToolError } from './device-adb.js';
import { type IosEngine, iosEngine } from './ios-engine.js';
import { type Simctl, simctl } from './ios-simctl.js';
import { hasXcode } from './ios-xcode.js';

const NS = 'ios-devices';
/** Looking for iPhones takes Xcode seconds, so it goes on beside the listing. */
const PHONES_FRESH_MS = 20_000;
/** The first listing waits this long for them; a later one takes the last answer. */
const FIRST_PHONES_MS = 3_000;

export interface IosDevicesDeps {
  enabled: () => boolean;
  simctl: () => Pick<Simctl, 'list' | 'boot' | 'shutdown'>;
  engine: () => Pick<IosEngine, 'phones' | 'close'>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

/** A simulator that is off is not a connected device; one on its way up or down cannot be used yet. */
const asDevice = ({ udid, label, state }: IosSimulator): ConnectedDevice => ({
  serial: udid,
  state: state === 'booted' ? 'device' : 'offline',
  model: label,
  isEmulator: true,
});

export function createIosDevices(deps: IosDevicesDeps) {
  let simulators: IosSimulator[] = [];
  let phones: ConnectedDevice[] = [];
  let looking: Promise<void> | null = null;
  let lookedAt: number | null = null;

  /** The simulators, or the last known ones: a listing that failed says nothing of them. */
  async function listSimulators(): Promise<IosSimulator[]> {
    const listed = await deps.simctl().list();
    if (listed.isOk()) simulators = listed.value;
    else
      log.warn('Could not list the iOS simulators', { namespace: NS, error: listed.error.message });
    return simulators;
  }

  function lookForPhones(): Promise<void> {
    looking ??= (async () => {
      const found = await deps.engine().phones();
      if (found.isOk()) phones = found.value;
      lookedAt = deps.now();
      looking = null;
    })();
    return looking;
  }

  async function listPhones(): Promise<ConnectedDevice[]> {
    const first = lookedAt === null;
    if (first || deps.now() - (lookedAt ?? 0) > PHONES_FRESH_MS) {
      const search = lookForPhones();
      if (first) await Promise.race([search, deps.sleep(FIRST_PHONES_MS)]);
    }
    return phones;
  }

  async function join(
    android: ResultAsync<ConnectedDevice[], DeviceToolError>,
  ): Promise<Result<ConnectedDevice[], DeviceToolError>> {
    const [listed, running, connected] = await Promise.all([
      android,
      listSimulators(),
      listPhones(),
    ]);
    // A Mac without the Android SDK still has its iOS devices.
    if (listed.isErr() && listed.error.code !== 'not-installed') return err(listed.error);
    return ok([
      ...listed.unwrapOr([]),
      ...running.filter(({ state }) => state !== 'shutdown').map(asDevice),
      ...connected,
    ]);
  }

  return {
    withIosDevices: (
      android: ResultAsync<ConnectedDevice[], DeviceToolError>,
    ): ResultAsync<ConnectedDevice[], DeviceToolError> =>
      deps.enabled() ? new ResultAsync(join(android)) : android,

    /** Every simulator, also the ones that are off; none without Xcode. */
    simulators: async (): Promise<IosSimulator[]> => (deps.enabled() ? listSimulators() : []),

    boot: (udid: string, headless = false): ResultAsync<void, DeviceToolError> =>
      deps.simctl().boot(udid, headless),

    /** Shut a simulator down, with the session on it. An iPhone is the user's to turn off. */
    stop(serial: string): ResultAsync<void, DeviceToolError> {
      if (!isIosSimulator(serial)) {
        return errAsync({
          code: 'invalid-arguments',
          message: `Refusing to stop "${serial}": it is a physical iPhone.`,
        });
      }
      return ResultAsync.fromSafePromise(deps.engine().close(serial)).andThen(() =>
        deps.simctl().shutdown(serial),
      );
    },
  };
}

type IosDevices = ReturnType<typeof createIosDevices>;
let own: IosDevices | null = null;

/** The iOS devices of this runner. */
export function iosDevices(): IosDevices {
  own ??= createIosDevices({
    enabled: hasXcode,
    simctl,
    engine: iosEngine,
    now: Date.now,
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  });
  return own;
}
