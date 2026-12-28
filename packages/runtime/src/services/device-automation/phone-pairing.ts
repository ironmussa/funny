/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 * @domain depends: device-adb, phone-discovery, device-lease-runtime
 *
 * Pairing a phone over Wi-Fi (openspec `device-connect-phone`, D2 and D3): one
 * short-lived session per user, in memory. It ends `connected` only when adb
 * lists the phone as usable.
 *
 * With a QR code, the code holds a service name and a password made here. The
 * phone that scans it announces itself under that name, and adb pairs with it
 * using that password. The password and the typed code go to adb by standard
 * input, and are never logged, stored or answered again.
 */

import { randomBytes, randomUUID } from 'crypto';
import { hostname } from 'os';

import type {
  PhonePairing,
  PhonePairingFailure,
  PhonePairingMethod,
  PhonePairingOverview,
  PhonePairingStart,
  PhonePairingStarted,
  PhonePairingState,
} from '@funny/shared/phone-connect';
import { Effect, Exit } from 'effect';
import { err, errAsync, ok, okAsync, type Result, type ResultAsync } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import {
  type ConnectedDevice,
  type DeviceToolError,
  listConnectedDevices,
  resolveAdbBinary,
  runAdb,
} from './device-adb.js';
import { deviceLeases } from './device-lease-runtime.js';
import {
  canDiscoverPhones,
  type PhoneAnnouncement,
  phoneAnnouncements,
} from './phone-discovery.js';
import { canConnectPhone } from './sandbox-android.js';

const NS = 'phone-pairing';

/** The legal moves; a state with none has ended. */
const NEXT: Record<PhonePairingState, readonly PhonePairingState[]> = {
  waiting: ['pairing', 'expired', 'cancelled'],
  pairing: ['connecting', 'failed', 'cancelled'],
  connecting: ['connected', 'failed', 'cancelled'],
  connected: [],
  expired: [],
  failed: [],
  cancelled: [],
};

const hasEnded = (state: PhonePairingState) => NEXT[state].length === 0;

interface PairingTimings {
  /** How long a QR code is good for. */
  expiryMs: number;
  pollMs: number;
  /** How long adb may take to accept or refuse the code. */
  pairMs: number;
  /** How long a paired phone may take to come online. */
  connectMs: number;
  /** How long adb gets to connect by itself before it is told to. */
  selfConnectMs: number;
}

const TIMINGS: PairingTimings = {
  expiryMs: 120_000,
  pollMs: 1_000,
  pairMs: 20_000,
  connectMs: 25_000,
  selfConnectMs: 3_000,
};

export interface PhonePairingDeps {
  installed: () => boolean;
  adb: typeof runAdb;
  devices: () => ResultAsync<ConnectedDevice[], DeviceToolError>;
  onEnded: (method: PhonePairingMethod, result: PhonePairingState) => void;
  timings?: Partial<PairingTimings>;
}

interface Session {
  view: PhonePairing;
  abort: AbortController;
}

/** Where to pair, and with what. */
interface Target {
  address: string;
  secret: string;
  connectAddress?: string;
}

/** What tells the paired phone from the other devices adb lists. */
interface PairedPhone {
  /** The name it announces for connections, from adb's answer. */
  guid: string | null;
  ip: string;
  connectAddress?: string;
}

const ipOf = (address: string) => address.slice(0, address.lastIndexOf(':'));

/** The paired phone among the devices, once it can be used. */
function onlinePhone(devices: ConnectedDevice[], phone: PairedPhone): ConnectedDevice | undefined {
  return devices.find(
    ({ serial, state }) =>
      state === 'device' &&
      ((phone.guid !== null && serial.startsWith(phone.guid)) || ipOf(serial) === phone.ip),
  );
}

/** Where the paired phone listens for connections, when it is known. */
function connectAddressOf(
  announced: PhoneAnnouncement[],
  { guid, ip, connectAddress }: PairedPhone,
): string | undefined {
  const own = announced.filter(({ kind }) => kind === 'connect');
  return (
    connectAddress ??
    own.find(({ name }) => guid !== null && name.startsWith(guid))?.address ??
    own.find(({ address }) => ipOf(address) === ip)?.address
  );
}

export function createPhonePairing(deps: PhonePairingDeps) {
  const timings = { ...TIMINGS, ...deps.timings };
  const sessions = new Map<string, Session>();

  /** Move on from the state the session is in; false when that is not legal (it was cancelled). */
  function move(
    session: Session,
    state: PhonePairingState,
    detail: Partial<PhonePairing> = {},
  ): boolean {
    if (!NEXT[session.view.state].includes(state)) return false;
    session.view = { ...session.view, ...detail, state };
    if (hasEnded(state)) {
      deps.onEnded(session.view.method, state);
      log.info('Phone pairing ended', {
        namespace: NS,
        method: session.view.method,
        state,
        failure: session.view.failure,
      });
    }
    return true;
  }

  const fail = (session: Session, failure: PhonePairingFailure) =>
    Effect.sync(() => void move(session, 'failed', { failure }));

  /** Waits for the phone that scanned the code; null when the code expired. */
  const scannedBy = (serviceName: string) =>
    Effect.gen(function* () {
      for (;;) {
        const announced = yield* Effect.promise((signal) => phoneAnnouncements(deps.adb, signal));
        const phone = announced.find((a) => a.kind === 'pairing' && a.name === serviceName);
        if (phone) return phone.address;
        yield* Effect.sleep(timings.pollMs);
      }
    }).pipe(
      Effect.timeoutOrElse({ duration: timings.expiryMs, orElse: () => Effect.succeed(null) }),
    );

  /** Pairs; the answer names the phone, or says why it did not work. */
  const pair = ({ address, secret, connectAddress }: Target) =>
    Effect.promise(async (signal): Promise<Result<PairedPhone, PhonePairingFailure>> => {
      const answer = await deps.adb(['pair', address], {
        secretInput: secret,
        timeoutMs: timings.pairMs,
        signal,
      });
      // adb has answered "Failed: …" with either exit code over its versions.
      const text = answer.match(
        (out) => out,
        (error) => error.message,
      );
      if (answer.isOk() && /successfully paired/i.test(text)) {
        const guid = /\[guid=([^\]\s]+)\]/.exec(text)?.[1] ?? null;
        return ok({ guid, ip: ipOf(address), connectAddress });
      }
      return err(/wrong password|connection was dropped/i.test(text) ? 'rejected' : 'unreachable');
    });

  /** Waits for the paired phone to come online, and connects to it when adb does not by itself. */
  const comesOnline = (phone: PairedPhone) =>
    Effect.gen(function* () {
      const since = Date.now();
      for (;;) {
        const listed = yield* Effect.promise(async () => (await deps.devices()).unwrapOr([]));
        const online = onlinePhone(listed, phone);
        if (online) return online;
        if (Date.now() - since >= timings.selfConnectMs) {
          const announced = yield* Effect.promise((signal) => phoneAnnouncements(deps.adb, signal));
          const address = connectAddressOf(announced, phone);
          // Its answer is not read: only being listed as usable counts.
          if (address) {
            yield* Effect.promise(async (signal) =>
              deps.adb(['connect', address], { timeoutMs: 5_000, signal }),
            );
          }
        }
        yield* Effect.sleep(timings.pollMs);
      }
    }).pipe(
      Effect.timeoutOrElse({ duration: timings.connectMs, orElse: () => Effect.succeed(null) }),
    );

  const pairAndConnect = (session: Session, target: Target) =>
    Effect.gen(function* () {
      if (!move(session, 'pairing')) return;
      const paired = yield* pair(target);
      if (paired.isErr()) return yield* fail(session, paired.error);
      if (!move(session, 'connecting')) return;
      const device = yield* comesOnline(paired.value);
      if (!device) return yield* fail(session, 'not-connected');
      move(session, 'connected', { serial: device.serial, model: device.model });
    });

  function run(session: Session, program: Effect.Effect<void>): void {
    void Effect.runPromiseExit(program, { signal: session.abort.signal }).then((exit) => {
      if (Exit.isSuccess(exit) || hasEnded(session.view.state)) return;
      log.error('Phone pairing stopped unexpectedly', { namespace: NS, state: session.view.state });
      if (!move(session, 'failed', { failure: 'unreachable' })) move(session, 'expired');
    });
  }

  function end(session: Session | undefined): void {
    if (session && move(session, 'cancelled')) session.abort.abort();
  }

  return {
    /** Start one, in place of the user's previous one. */
    start(
      userId: string,
      body: PhonePairingStart,
    ): ResultAsync<PhonePairingStarted, DeviceToolError> {
      if (!canConnectPhone()) {
        return errAsync({
          code: 'invalid-arguments',
          message: 'A phone cannot be connected to a sandbox.',
        });
      }
      if (!deps.installed()) {
        return errAsync({
          code: 'not-installed',
          message: 'Android platform-tools (adb) not found in PATH or ANDROID_HOME.',
        });
      }
      end(sessions.get(userId));
      const session: Session = {
        view: { id: randomUUID(), method: body.method, state: 'waiting' },
        abort: new AbortController(),
      };
      sessions.set(userId, session);
      if (body.method === 'code') {
        run(session, pairAndConnect(session, { ...body, secret: body.code }));
        return okAsync({ pairing: session.view });
      }
      const serviceName = `funny-${randomBytes(6).toString('hex')}`;
      const secret = randomBytes(12).toString('hex');
      run(
        session,
        Effect.gen(function* () {
          const address = yield* scannedBy(serviceName);
          if (address) yield* pairAndConnect(session, { address, secret });
          else move(session, 'expired');
        }),
      );
      return okAsync({ pairing: session.view, qr: `WIFI:T:ADB;S:${serviceName};P:${secret};;` });
    },

    /** The user's last pairing and what the dialog needs around it. */
    async overview(userId: string): Promise<PhonePairingOverview> {
      const usable = canConnectPhone() && deps.installed();
      const [discovery, announced] = usable
        ? await Promise.all([canDiscoverPhones(deps.adb), phoneAnnouncements(deps.adb)])
        : [false, []];
      return {
        pairing: sessions.get(userId)?.view ?? null,
        discovery,
        host: hostname(),
        phones: announced
          .filter(({ kind }) => kind === 'pairing')
          .map(({ name, address }) => ({ name, address })),
      };
    },

    /** Cancel the user's pairing `id`; false when they have none by that id. */
    cancel(userId: string, id: string): boolean {
      const session = sessions.get(userId);
      if (session?.view.id !== id) return false;
      end(session);
      return true;
    },
  };
}

/** This runner's pairings. */
export const phonePairing = createPhonePairing({
  installed: () => resolveAdbBinary() !== null,
  adb: runAdb,
  devices: listConnectedDevices,
  onEnded: (method, result) => {
    metric('device.phone.pairing', 1, {
      unit: '1',
      type: 'sum',
      attributes: { method, result },
    });
    if (result === 'connected') void deviceLeases().phoneArrived();
  },
});
