/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: device-lease-book, device-lease-emulators, device-lease-line, device-lease-use, phone-requests
 *
 * Which thread may use which Android device of this runner, and the line for an
 * emulator (openspec `device-emulator-queue`). An agent's device is reserved for
 * its thread. When as many emulators run as the user allows, a thread waits in
 * line with its turn ended, and is woken once its emulator has booted.
 *
 * A single scan, armed only while the book has something in it, ends the
 * reservations nobody uses and serves the line. While a thread waits for a
 * phone, a shorter one looks for it (`phone-requests.ts`).
 */

import type { DeviceReservations } from '@funny/shared/device-reservations';
import { isIosSimulator } from '@funny/shared/ios-device';
import type { PhoneHelperState, PhoneRequestView } from '@funny/shared/phone-connect';
import { errAsync, ok, okAsync, ResultAsync } from 'neverthrow';

import type { ConnectedDevice, DeviceToolError } from './device-adb.js';
import { createGestureHelpers, type HelperRefusal } from './device-gesture-helper.js';
import {
  createLeaseBook,
  isEmulator,
  leaseError,
  type DeviceLeaseDeps,
  type LeaseOwner,
  type StartRequest,
} from './device-lease-book.js';
import { createLeaseEmulators } from './device-lease-emulators.js';
import { createLeaseLine, type StartAnswer } from './device-lease-line.js';
import type { DeviceLease } from './device-lease-store.js';
import { createLeaseUse } from './device-lease-use.js';
import { isSameDevice, onePerPhone } from './phone-identity.js';
import { createPhoneRequests, type PhoneAnswer } from './phone-requests.js';

/** How long a reservation outlives its thread's work, with and without a thread waiting. */
export const IDLE_WITH_LINE_MS = 2 * 60_000;
export const IDLE_ALONE_MS = 15 * 60_000;
const SCAN_MS = 15_000;
/** How often a phone is looked for while a thread waits for one. */
const PHONE_SCAN_MS = 3_000;

export function createDeviceLeases(deps: DeviceLeaseDeps) {
  const book = createLeaseBook(deps);
  const helpers = createGestureHelpers(deps, book);
  const emulators = createLeaseEmulators(deps, book, () => {
    void line.serve();
    void tidy();
  });
  const line = createLeaseLine(deps, book, emulators);
  const users = createLeaseUse(deps, book, emulators);
  const phones = createPhoneRequests(deps, book, emulators);
  /** When a panel last showed a device, by serial. */
  const viewedAt = new Map<string, number>();
  /** Devices missing from the last scan: one adb hiccup does not end a reservation. */
  let missing = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let phoneTimer: ReturnType<typeof setTimeout> | null = null;
  let running = false;

  /** Take funny's helper app off the devices nobody holds any more. */
  async function tidy(): Promise<void> {
    if (book.helperDevices.length === 0) return;
    const listed = await book.devices();
    if (listed.isOk()) await helpers.tidy(listed.value);
  }

  async function checkLease(lease: DeviceLease, gone: ReadonlySet<string>): Promise<void> {
    if (lease.state === 'releasing') return emulators.continueLease(lease);
    const dead = lease.pid !== null && !deps.alive(lease.pid, lease.avd ?? '');
    if (lease.state === 'ready' && gone.has(lease.serial) && (dead || missing.has(lease.serial))) {
      book.notices[lease.threadId] = book.exitText(lease);
      emulators.finish(lease, 'exited');
      return;
    }
    const thread = await deps.thread(lease.threadId);
    if (!thread) return;
    if (thread.activity === 'gone') {
      void emulators.end(lease, 'thread-gone');
      return;
    }
    if (lease.state === 'starting') return emulators.continueLease(lease);
    if (thread.activity === 'working') {
      lease.activeAt = deps.now();
      return;
    }
    const waitedFor = isEmulator(lease.serial) && book.waiters.length > 0;
    const seen = waitedFor ? 0 : (viewedAt.get(lease.serial) ?? 0);
    const idle = deps.now() - Math.max(lease.activeAt, seen);
    if (idle < (waitedFor ? IDLE_WITH_LINE_MS : IDLE_ALONE_MS)) return;
    book.notices[lease.threadId] =
      `${lease.serial} was given back: your thread had stopped using it.`;
    void emulators.end(lease, 'idle');
  }

  async function scan(): Promise<void> {
    const listed = await book.devices();
    if (listed.isOk()) {
      const gone = new Set(
        book.leases
          .filter((lease) => !listed.value.some((device) => isSameDevice(device, lease)))
          .map(({ serial }) => serial),
      );
      for (const lease of [...book.leases]) await checkLease(lease, gone);
      missing = gone;
      void helpers.tidy(listed.value);
    }
    for (const waiter of [...book.waiters]) {
      const thread = await deps.thread(waiter.threadId);
      if (thread?.activity === 'gone') book.leaveLine(waiter.threadId);
    }
    await phones.dropGone();
    await phones.settle();
    await line.serve();
  }

  function armPhones(): void {
    if (!running || !phones.waiting() || phoneTimer) return;
    phoneTimer = setTimeout(() => {
      phoneTimer = null;
      void phones.settle().finally(armPhones);
    }, PHONE_SCAN_MS);
    phoneTimer.unref?.();
  }

  const holdsSomething = () =>
    book.leases.length > 0 || book.waiters.length > 0 || phones.waiting() || helpers.kept();

  function arm(): void {
    armPhones();
    const needed = running && holdsSomething();
    if (!needed || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void scan().finally(arm);
    }, SCAN_MS);
    timer.unref?.();
  }

  book.watch(arm);

  /** Keep what still runs: an emulator is ours when its serial still runs the same AVD. */
  async function resumeLease(lease: DeviceLease, devices: ConnectedDevice[]): Promise<void> {
    const online = devices.some((device) => isSameDevice(device, lease));
    const avd = online && isEmulator(lease.serial) ? await deps.avdOf(lease.serial) : null;
    const reused = online && avd !== null && lease.avd !== null && avd !== lease.avd;
    const alive = lease.pid !== null && deps.alive(lease.pid, lease.avd ?? '');
    if (reused || (!online && !alive)) {
      if (lease.state !== 'releasing') book.notices[lease.threadId] = book.exitText(lease);
      if (lease.wake) requeue(lease);
      book.apply(lease, 'gone');
      return;
    }
    emulators.continueLease(lease);
  }

  /** A thread whose emulator was lost before it was told goes back to the front of the line. */
  function requeue({ threadId, userId, avd, since }: DeviceLease): void {
    delete book.notices[threadId];
    if (avd) book.waiters.unshift({ threadId, userId, avd, since });
  }

  async function resume(): Promise<void> {
    running = true;
    if (!holdsSomething()) return tidy();
    const listed = await book.devices();
    // Without adb nothing is known to be gone; the scan looks again.
    if (listed.isOk()) {
      await book.exclusive(async () => {
        for (const lease of [...book.leases]) await resumeLease(lease, listed.value);
      });
      await line.serve();
      void tidy();
    }
    arm();
  }

  return {
    /** Compare the book with what runs, then keep it served. Called at runner startup. */
    resume,

    /** Reserve an emulator, or join the line. Waits up to `waitMs` for the boot. */
    start: (request: StartRequest, waitMs: number): ResultAsync<StartAnswer, DeviceToolError> =>
      new ResultAsync(line.start(request, waitMs)),

    /** The device a call of this thread acts on, reserved for it. */
    use: (who: LeaseOwner, serial?: string): ResultAsync<string, DeviceToolError> =>
      new ResultAsync(
        book.exclusive(async () => {
          const used = await users.use(who, serial);
          if (used.isOk()) phones.took(who.threadId, used.value);
          return used;
        }),
      ),

    /** Call before a gesture; answers whether it puts funny's helper app on the device. */
    beforeGesture: (serial: string): Promise<boolean> => helpers.beforeGesture(serial),

    /** Whether the engine may read a device: on a phone, only when its app is there already. */
    mayReadWithEngine: (serial: string): Promise<boolean> => helpers.mayReadWithEngine(serial),

    /** What the user said about keeping the helper app on a phone, by the phone's own serial. */
    helperState: (phoneId: string): PhoneHelperState => helpers.state(phoneId),

    /** The user's answer: keep the helper app on the phone, or take it off. */
    keepHelper: (phoneId: string): Promise<HelperRefusal | null> => helpers.keep(phoneId),
    dropHelper: (phoneId: string): Promise<HelperRefusal | null> => helpers.drop(phoneId),

    /** The same for the user's own gesture in the panel, which needs no reservation. */
    beforePanelGesture: (serial: string): Promise<boolean> =>
      // The scan takes the helper off once the user stops.
      helpers.beforePanelGesture(serial).finally(arm),

    /** The agent is done with its device (or its place in line). Answers what happened. */
    stop: (threadId: string, serial?: string): ResultAsync<string, DeviceToolError> =>
      new ResultAsync(
        (async () => {
          const nothingHeld = !serial && book.holds(threadId).length === 0;
          if (nothingHeld && phones.withdraw(threadId)) {
            return ok('Your thread no longer asks for a phone.');
          }
          return users.stop(threadId, serial);
        })(),
      ),

    /** A phone for the thread: one that is free now, or a request its owner sees. */
    askForPhone: (who: LeaseOwner, reason?: string): ResultAsync<PhoneAnswer, DeviceToolError> =>
      new ResultAsync(phones.ask(who, reason)),

    /** A connected iPhone for the thread; an error says how the user connects one. */
    takeIphone: (who: LeaseOwner): ResultAsync<string, DeviceToolError> =>
      new ResultAsync(phones.takeIphone(who)),

    /** A phone may have come online: give it to the thread that waits, if any. */
    phoneArrived: (): Promise<void> => phones.settle(),

    phoneRequest: (userId: string, id: string): PhoneRequestView | null => phones.view(userId, id),

    declinePhone: (userId: string, id: string): PhoneRequestView | null =>
      phones.decline(userId, id),

    /**
     * Why the user cannot start `avd` now, or null. The emulator refuses to run an
     * AVD beside clean instances of it, and exits without a word to the panel.
     */
    async startProblem(avd: string): Promise<string | null> {
      const lease = book.leases.find((held) => held.origin === 'agent' && held.avd === avd);
      if (!lease) return null;
      const title = await book.titleOf(lease.threadId);
      if (isIosSimulator(lease.serial)) return `The thread "${title}" is using ${avd}.`;
      return `The thread "${title}" is using a clean copy of ${avd} (${lease.serial}). Release it first to start your own.`;
    },

    /** The user takes a device back from its thread. Answers whether its emulator stops with it. */
    release(serial: string): ResultAsync<boolean, DeviceToolError> {
      const lease = book.leaseOn(serial);
      if (!lease) return errAsync(leaseError('invalid-arguments', `No thread is using ${serial}.`));
      if (lease.state !== 'releasing') {
        book.notices[lease.threadId] = `The user released ${serial} in the Device panel.`;
        void emulators.end(lease, 'user-released');
      }
      return okAsync(lease.origin === 'agent');
    },

    /** The user takes a thread out of the line; its agent is told. */
    removeFromLine(threadId: string): ResultAsync<void, DeviceToolError> {
      const waiter = book.leaveLine(threadId);
      if (!waiter) return errAsync(leaseError('invalid-arguments', 'That thread is not in line.'));
      void deps.wake(waiter.userId, threadId, REMOVED_TEXT);
      return okAsync(undefined);
    },

    /** A panel shows this device: an idle reservation with nobody waiting is kept. */
    viewed(serial: string): void {
      const lease = book.leaseOn(serial);
      if (lease) viewedAt.set(lease.serial, deps.now());
    },

    /** Look at every reservation now (the scan's own step). */
    scan,

    /** The reservations and the line, with the threads' names. */
    async overview(userId: string, devices: ConnectedDevice[]): Promise<DeviceReservations> {
      // An unplugged phone that came back is first seen here.
      void helpers.tidy(devices);
      const named = async ({ threadId }: { threadId: string }) => ({
        threadId,
        title: await book.titleOf(threadId),
      });
      return {
        limit: await deps.maxEmulators(userId),
        running: line.runningEmulators(devices),
        leases: await Promise.all(
          book.leases.map(async (lease) => ({
            // As the panel lists it: a phone connected both ways is there by one serial.
            serial:
              onePerPhone(devices).find((d) => isSameDevice(d, lease))?.serial ?? lease.serial,
            avd: lease.avd,
            state: lease.state,
            since: lease.since,
            startedForAgent: lease.origin === 'agent',
            ...(await named(lease)),
          })),
        ),
        line: await Promise.all(
          book.waiters.map(async (waiter) => ({
            avd: waiter.avd,
            since: waiter.since,
            ...(await named(waiter)),
          })),
        ),
      };
    },

    /** Stop looking at the book (runner shutdown). Emulators keep running. */
    close(): void {
      running = false;
      if (timer) clearTimeout(timer);
      if (phoneTimer) clearTimeout(phoneTimer);
      timer = null;
      phoneTimer = null;
    },
  };
}

export type DeviceLeases = ReturnType<typeof createDeviceLeases>;

const REMOVED_TEXT =
  'The user took this thread out of the line for an emulator. Do not ask for one again ' +
  'unless they tell you to; go on without it, or say what is left to test.';
