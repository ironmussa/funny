/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 * @domain depends: device-lease-store, device-lease-state
 *
 * The book of device reservations and the line for an emulator (openspec
 * `device-emulator-queue`), and the only writer of both. Every change is saved,
 * and moves a reservation along the table of `device-lease-state.ts`. A decision
 * that reads and then writes runs in one serialized step (`exclusive`), so two
 * calls cannot take the same place.
 */

import { isIosSimulator } from '@funny/shared/ios-device';
import type { ResultAsync } from 'neverthrow';

import type { ConnectedDevice, DeviceToolError } from './device-adb.js';
import { nextLeaseState, type LeaseEvent } from './device-lease-state.js';
import type { DeviceLease, DeviceWaiter, LeaseBook, LeaseStore } from './device-lease-store.js';
import type { PhoneHelperAnswer } from './known-phones.js';
import { isSameDevice } from './phone-identity.js';
import type { PhoneRequestOutcome } from './phone-request-state.js';

/** Notices nobody read (their threads never used a device again) are dropped past this. */
const MAX_NOTICES = 50;

export type LeaseEndReason =
  | 'stopped'
  | 'idle'
  | 'thread-gone'
  | 'user-released'
  | 'exited'
  | 'boot-failed'
  | 'wake-failed';

export interface LeaseThread {
  title: string;
  /** `working` keeps the reservation; `gone` (deleted or archived) ends it. */
  activity: 'working' | 'idle' | 'gone';
}

export interface DeviceLeaseDeps {
  store: LeaseStore;
  now(): number;
  sleep(ms: number): Promise<void>;
  devices(): ResultAsync<ConnectedDevice[], DeviceToolError>;
  /** The AVD an online emulator runs, or a simulator's label; null when it does not say. */
  avdOf(serial: string): Promise<string | null>;
  /** The UDID of the iOS simulator with this label; null when `avd` is an AVD. */
  simulatorOf(avd: string): Promise<string | null>;
  booted(serial: string): Promise<boolean>;
  portFree(port: number): Promise<boolean>;
  start(
    avd: string,
    options: { headless?: boolean; serial: string },
  ): ResultAsync<{ pid: number | undefined }, DeviceToolError>;
  stop(serial: string): ResultAsync<unknown, DeviceToolError>;
  /** Whether `pid` still is the emulator of `avd` (a reused pid is not). */
  alive(pid: number, avd: string): boolean;
  kill(pid: number, force: boolean): void;
  /** The last lines an emulator started here printed. */
  outputTail(serial: string): string;
  maxEmulators(userId: string): Promise<number>;
  /** Null when it could not be read: nothing is decided from that. */
  thread(threadId: string): Promise<LeaseThread | null>;
  /** Start the thread's agent, or queue behind its turn. False when it was not delivered. */
  wake(userId: string, threadId: string, text: string): Promise<boolean>;
  /** The book changed: tell the panels of these users. */
  changed(userIds: string[]): void;
  /** The helper app of two-finger gestures (`device-gesture-helper.ts`). */
  gestureHelper: {
    /** Null when adb did not say. */
    installed(serial: string): Promise<boolean | null>;
    /** Whether the device is now without it. */
    remove(serial: string): Promise<boolean>;
    /** Put it on a phone; waits for the user, whom Google Play Protect may ask there. */
    install(serial: string): Promise<void>;
    /** What the user said about keeping it on a phone, by its own serial. */
    answer(phoneId: string): PhoneHelperAnswer | null;
    setAnswer(phoneId: string, answer: PhoneHelperAnswer): void;
  };
  /** A reservation ended: let go of what the device tools kept on the device. */
  released(serial: string): void;
  onWaited(ms: number): void;
  onLine(length: number): void;
  onEnded(reason: LeaseEndReason): void;
  onPhoneRequest(outcome: PhoneRequestOutcome): void;
}

export interface StartRequest {
  threadId: string;
  userId: string;
  avd: string;
  headless?: boolean;
}

export type LeaseOwner = Pick<StartRequest, 'threadId' | 'userId'>;

/** An Android emulator or an iOS simulator: one the runner starts and stops. */
export const isEmulator = (serial: string) =>
  serial.startsWith('emulator-') || isIosSimulator(serial);

export const leaseError = (code: DeviceToolError['code'], message: string): DeviceToolError => ({
  code,
  message,
});

export function createLeaseBook(deps: DeviceLeaseDeps) {
  const book: LeaseBook = deps.store.load();
  let tail: Promise<unknown> = Promise.resolve();
  let onChange: () => void = () => {};
  /** The phone behind each serial, as last listed. */
  let hardwareIds = new Map<string, string>();

  /** What adb lists now. */
  function devices(): ResultAsync<ConnectedDevice[], DeviceToolError> {
    return deps.devices().map((listed) => {
      hardwareIds = new Map(
        listed.flatMap(({ serial, hardwareId }) => (hardwareId ? [[serial, hardwareId]] : [])),
      );
      return listed;
    });
  }

  /** One change of the book at a time. */
  function exclusive<T>(step: () => Promise<T>): Promise<T> {
    const result = tail.then(step);
    tail = result.catch(() => undefined);
    return result;
  }

  function commit(userId: string): void {
    for (const threadId of Object.keys(book.notices).slice(0, -MAX_NOTICES)) {
      delete book.notices[threadId];
    }
    deps.store.save(book);
    deps.onLine(book.waiters.length);
    const users = [...book.leases, ...book.waiters].map((entry) => entry.userId);
    deps.changed([...new Set([userId, ...users])]);
    onChange();
  }

  const holds = (threadId: string) =>
    book.leases.filter((lease) => lease.threadId === threadId && lease.state !== 'releasing');
  const emulatorOf = (threadId: string) => holds(threadId).find((l) => isEmulator(l.serial));
  /** The reservation of a device, by either serial of a phone connected both ways. */
  const leaseOn = (serial: string) =>
    book.leases.find((lease) =>
      isSameDevice(lease, { serial, hardwareId: hardwareIds.get(serial) }),
    );

  /** Apply an event to a reservation still in the book. */
  function apply(lease: DeviceLease, event: LeaseEvent): boolean {
    if (!book.leases.includes(lease)) return false;
    const next = nextLeaseState(lease.state, event);
    if (!next) return false;
    if (next === 'ended') {
      book.leases.splice(book.leases.indexOf(lease), 1);
    } else {
      lease.state = next;
    }
    commit(lease.userId);
    return true;
  }

  function reserve(
    request: Pick<StartRequest, 'threadId' | 'userId'>,
    device: Pick<DeviceLease, 'serial' | 'avd' | 'origin' | 'state' | 'wake'>,
  ): DeviceLease {
    const now = deps.now();
    const lease: DeviceLease = {
      threadId: request.threadId,
      userId: request.userId,
      hardwareId: hardwareIds.get(device.serial) ?? null,
      pid: null,
      since: now,
      activeAt: now,
      ...device,
    };
    book.leases.push(lease);
    commit(request.userId);
    return lease;
  }

  function leaveLine(threadId: string): DeviceWaiter | null {
    const index = book.waiters.findIndex((waiter) => waiter.threadId === threadId);
    if (index < 0) return null;
    const [waiter] = book.waiters.splice(index, 1);
    commit(waiter.userId);
    return waiter;
  }

  function exitText(lease: DeviceLease): string {
    const output = lease.origin === 'agent' ? deps.outputTail(lease.serial).trim() : '';
    const what = `The device ${lease.serial}${lease.avd ? ` (${lease.avd})` : ''} your thread was using is gone: it exited or was disconnected.`;
    return output ? `${what} Its last output:\n${output}` : what;
  }

  /** Why the thread's device is gone, told once. */
  function takeNotice(threadId: string): string | undefined {
    const notice = book.notices[threadId];
    if (!notice) return undefined;
    delete book.notices[threadId];
    deps.store.save(book);
    return notice;
  }

  async function titleOf(threadId: string): Promise<string> {
    return (await deps.thread(threadId))?.title ?? threadId;
  }

  return {
    leases: book.leases,
    waiters: book.waiters,
    phoneRequests: book.phoneRequests,
    helperDevices: book.helperDevices,
    save: () => deps.store.save(book),
    notices: book.notices,
    devices,
    exclusive,
    commit,
    holds,
    emulatorOf,
    leaseOn,
    apply,
    reserve,
    leaveLine,
    exitText,
    takeNotice,
    titleOf,
    /** Called after every change (the scan is armed while the book holds something). */
    watch(listener: () => void): void {
      onChange = listener;
    },
  };
}

export type Book = ReturnType<typeof createLeaseBook>;
