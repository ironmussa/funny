/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 * @domain depends: device-adb, phone-discovery, phone-identity
 *
 * The phones that were connected to this runner (openspec
 * `device-connect-phone`, D7), by hardware serial: the one thing that stays the
 * same between USB and Wi-Fi and between two connections. A paired phone that
 * announces itself is reconnected without a code.
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { join } from 'path';

import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import {
  type KnownPhone,
  type PhoneReconnectAnswer,
  phoneTransport,
} from '@funny/shared/phone-connect';
import { Effect } from 'effect';
import type { ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { DATA_DIR } from '../../lib/data-dir.js';
import { log } from '../../lib/logger.js';
import {
  type ConnectedDevice,
  type DeviceToolError,
  listConnectedDevices,
  runAdb,
} from './device-adb.js';
import { iosDevices } from './ios-devices.js';
import { phoneAnnouncements } from './phone-discovery.js';
import { canConnectPhone } from './sandbox-android.js';

const NS = 'known-phones';
/** The ones connected longest ago are dropped past this. */
const MAX_PHONES = 20;
/** What a maker left in every phone of a model names none of them. */
const SHARED_IDS = new Set(['unknown', '0123456789ABCDEF']);

const phoneSchema = z.object({
  id: z.string(),
  model: z.string().nullable(),
  lastConnectedAt: z.number(),
  /** What the user said about the helper app (`device-gesture-helper.ts`); absent until they do. */
  helper: z.enum(['kept', 'declined']).optional(),
});
export type PhoneHelperAnswer = 'kept' | 'declined';
type StoredPhone = z.infer<typeof phoneSchema>;

export interface PhoneStore {
  load(): StoredPhone[];
  save(phones: StoredPhone[]): void;
}

/** One private file, written whole and renamed; an unreadable one is an empty list. */
export function filePhoneStore(file = join(DATA_DIR, 'device-phones.json')): PhoneStore {
  return {
    load() {
      if (!existsSync(file)) return [];
      try {
        const parsed = parseStoredJson(z.array(phoneSchema), readFileSync(file, 'utf8'), file);
        return parsed.ok ? parsed.value : [];
      } catch {
        return [];
      }
    },
    save(phones) {
      const tmp = `${file}.tmp`;
      try {
        writeFileSync(tmp, JSON.stringify(phones, null, 2), { mode: 0o600 });
        renameSync(tmp, file);
      } catch (error) {
        log.error('Could not save the known phones', { namespace: NS, error: errorMessage(error) });
      }
    },
  };
}

export interface KnownPhonesDeps {
  store: PhoneStore;
  /** Whether phones can be connected here: a sandbox's Android is not one. */
  enabled: () => boolean;
  adb: typeof runAdb;
  devices: () => ResultAsync<ConnectedDevice[], DeviceToolError>;
  now: () => number;
  timings?: Partial<typeof TIMINGS>;
}

const TIMINGS = {
  pollMs: 1_000,
  /** How long to look for the phone on the network. */
  findMs: 4_000,
  /** How long a phone that was found may take to come online. */
  connectMs: 10_000,
};

/** One connection of a device: adb gives each a new transport, so a reused address is told apart. */
const connectionOf = ({ serial, transportId }: ConnectedDevice) => `${serial} ${transportId ?? ''}`;

const isOnlinePhone = ({ isEmulator, state }: ConnectedDevice) => !isEmulator && state === 'device';

export function createKnownPhones(deps: KnownPhonesDeps) {
  const timings = { ...TIMINGS, ...deps.timings };
  let phones = deps.store.load();
  /** The hardware serial behind each connection adb lists; one is remembered when it gets here. */
  const identified = new Map<string, string>();

  async function readId(serial: string): Promise<string | null> {
    const read = await deps.adb(['shell', 'getprop', 'ro.serialno'], { serial, timeoutMs: 5_000 });
    const id = read.unwrapOr('').trim();
    return /^[\w.:-]{1,64}$/.test(id) && !SHARED_IDS.has(id) ? id : null;
  }

  function remember(id: string, model: string | undefined): void {
    const known = phones.find((phone) => phone.id === id);
    const phone = {
      ...known,
      id,
      model: model ?? known?.model ?? null,
      lastConnectedAt: deps.now(),
    };
    phones = [phone, ...phones.filter((other) => other !== known)].slice(0, MAX_PHONES);
    deps.store.save(phones);
  }

  /** Name the phone behind each device, and remember the ones that just connected. */
  async function identify(devices: ConnectedDevice[]): Promise<ConnectedDevice[]> {
    if (!deps.enabled()) return devices;
    const listed = new Set(devices.map(connectionOf));
    for (const connection of identified.keys()) {
      if (!listed.has(connection)) identified.delete(connection);
    }
    await Promise.all(
      devices.map(async (device) => {
        const connection = connectionOf(device);
        if (!isOnlinePhone(device) || identified.has(connection)) return;
        const id = await readId(device.serial);
        // Another listing may have named it meanwhile.
        if (!id || identified.has(connection)) return;
        identified.set(connection, id);
        remember(id, device.model);
      }),
    );
    return devices.map((device) => {
      const hardwareId = identified.get(connectionOf(device));
      return hardwareId ? { ...device, hardwareId } : device;
    });
  }

  const devices = (): ResultAsync<ConnectedDevice[], DeviceToolError> =>
    deps.devices().map(identify);

  const connectionsOf = async (id: string) =>
    (await devices())
      .unwrapOr([])
      .filter((device) => device.hardwareId === id && isOnlinePhone(device));

  /** `look` again and again until it answers something; null when `limitMs` pass. */
  const until = <T>(limitMs: number, look: () => Promise<T | undefined>) =>
    Effect.gen(function* () {
      for (;;) {
        const found = yield* Effect.promise(look);
        if (found !== undefined) return found;
        yield* Effect.sleep(timings.pollMs);
      }
    }).pipe(Effect.timeoutOrElse({ duration: limitMs, orElse: () => Effect.succeed(null) }));

  const reconnectPhone = (id: string) =>
    Effect.gen(function* () {
      const [online] = yield* Effect.promise(() => connectionsOf(id));
      if (online) return { state: 'connected', serial: online.serial } as const;
      const address = yield* until(timings.findMs, async () => {
        const announced = await phoneAnnouncements(deps.adb);
        // Android announces `adb-<hardware serial>-<random>`.
        const own = announced.find((a) => a.kind === 'connect' && a.name.startsWith(`adb-${id}-`));
        return own?.address;
      });
      if (!address) return { state: 'not-found' } as const;
      const serial = yield* until(timings.connectMs, async () => {
        // Its answer is not read: only being listed as usable counts.
        await deps.adb(['connect', address], { timeoutMs: 5_000 });
        return (await connectionsOf(id))[0]?.serial;
      });
      return serial
        ? ({ state: 'connected', serial } as const)
        : ({ state: 'not-connected' } as const);
    });

  return {
    /** What adb lists, each phone with its hardware serial. */
    devices,

    /** The phones that were connected, the last one first, and whether each is now. */
    list(connected: readonly ConnectedDevice[]): KnownPhone[] {
      return phones.map(({ id, model, lastConnectedAt }) => ({
        id,
        model,
        lastConnectedAt,
        connected: connected.some((d) => d.hardwareId === id && isOnlinePhone(d)),
      }));
    },

    helperAnswer: (id: string): PhoneHelperAnswer | null =>
      phones.find((phone) => phone.id === id)?.helper ?? null,

    setHelperAnswer(id: string, helper: PhoneHelperAnswer): void {
      phones = phones.map((phone) => (phone.id === id ? { ...phone, helper } : phone));
      deps.store.save(phones);
    },

    /** Connect a paired phone again; null when it is not a known one. */
    async reconnect(id: string): Promise<PhoneReconnectAnswer | null> {
      if (!phones.some((phone) => phone.id === id)) return null;
      return Effect.runPromise(reconnectPhone(id));
    },

    /** Disconnect a phone and take it off the list; false when it is not a known one. */
    async forget(id: string): Promise<boolean> {
      if (!phones.some((phone) => phone.id === id)) return false;
      for (const device of await connectionsOf(id)) {
        // A cable is the user's to unplug; its connection stays identified, so it is not
        // remembered again before it is plugged in again.
        if (phoneTransport(device.serial) === 'wifi') await deps.adb(['disconnect', device.serial]);
      }
      phones = phones.filter((phone) => phone.id !== id);
      deps.store.save(phones);
      return true;
    },
  };
}

let known: ReturnType<typeof createKnownPhones> | null = null;

/** This runner's phones, read from their file the first time. */
export function knownPhones(): ReturnType<typeof createKnownPhones> {
  known ??= createKnownPhones({
    store: filePhoneStore(),
    enabled: canConnectPhone,
    adb: runAdb,
    devices: listConnectedDevices,
    now: Date.now,
  });
  return known;
}

/** `listConnectedDevices`, with each phone's hardware serial, and the iOS devices of a Mac. */
export const listIdentifiedDevices = (): ResultAsync<ConnectedDevice[], DeviceToolError> =>
  iosDevices().withIosDevices(knownPhones().devices());
