/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: device-lease-book
 *
 * Boots and stops the emulators behind the reservations (openspec
 * `device-emulator-queue`, D3 and D6). Both take a while, so they run outside the
 * book's serialized step; what the thread is told, and who gets the place next,
 * follows from how they end.
 */

import { isIosSimulator } from '@funny/shared/ios-device';
import { err, ok, type Result } from 'neverthrow';

import type { DeviceToolError } from './device-adb.js';
import {
  leaseError,
  type Book,
  type DeviceLeaseDeps,
  type LeaseEndReason,
} from './device-lease-book.js';
import type { DeviceLease } from './device-lease-store.js';

/** A boot that takes longer is given up; the place goes to the next in line. */
const BOOT_LIMIT_MS = 4 * 60_000;
const POLL_MS = 2_000;
/** An emulator that has not left by then is killed. */
const STOP_LIMIT_MS = 20_000;

export type Boot = Promise<Result<string, DeviceToolError>>;

/** `placeFreed` runs after each reservation that ended. */
export function createLeaseEmulators(deps: DeviceLeaseDeps, book: Book, placeFreed: () => void) {
  /** Boots in progress, by serial. */
  const boots = new Map<string, Boot>();
  /** Stops in progress, by serial. */
  const stops = new Map<string, Promise<void>>();

  /** Whether the start of `lease` was given up while it booted. */
  const abandoned = (lease: DeviceLease) =>
    !book.leases.includes(lease) || lease.state !== 'starting';

  async function bootOutcome(lease: DeviceLease): Promise<Result<string, DeviceToolError>> {
    const avd = lease.avd ?? '';
    const deadline = deps.now() + BOOT_LIMIT_MS;
    while (deps.now() < deadline) {
      if (abandoned(lease)) return err(leaseError('command-failed', 'The start was cancelled.'));
      if (await deps.booted(lease.serial)) return ok(lease.serial);
      if (lease.pid !== null && !deps.alive(lease.pid, avd)) {
        return err(leaseError('command-failed', book.exitText(lease)));
      }
      await deps.sleep(POLL_MS);
    }
    const seconds = BOOT_LIMIT_MS / 1000;
    return err(
      leaseError('boot-timeout', `Emulator "${avd}" did not finish booting within ${seconds} s.`),
    );
  }

  async function bringUp(
    lease: DeviceLease,
    launch: { headless?: boolean } | null,
  ): Promise<Result<string, DeviceToolError>> {
    if (launch) {
      const started = await deps.start(lease.avd ?? '', { ...launch, serial: lease.serial });
      if (started.isErr()) return err(started.error);
      lease.pid = started.value.pid ?? null;
      // Given back while its process started: whoever ended it had no pid to stop.
      if (abandoned(lease) && lease.pid !== null) deps.kill(lease.pid, true);
      book.commit(lease.userId);
    }
    return bootOutcome(lease);
  }

  /** Boot a reserved emulator in the background and tell its thread if it no longer listens. */
  function boot(lease: DeviceLease, launch: { headless?: boolean } | null): Boot {
    const outcome = bringUp(lease, launch).then(async (result) => {
      if (result.isOk()) {
        lease.activeAt = deps.now();
        if (book.apply(lease, 'booted') && lease.wake) await tell(lease);
        return result;
      }
      if (abandoned(lease)) return result;
      const { wake } = lease;
      void end(lease, 'boot-failed');
      if (wake) await deps.wake(lease.userId, lease.threadId, bootFailedText(result.error));
      return result;
    });
    boots.set(lease.serial, outcome);
    void outcome.finally(() => {
      if (boots.get(lease.serial) === outcome) boots.delete(lease.serial);
    });
    return outcome;
  }

  /** Wake the thread whose emulator is ready; one that cannot be woken gives it back. */
  async function tell(lease: DeviceLease): Promise<void> {
    lease.wake = false;
    book.commit(lease.userId);
    const delivered = await deps.wake(lease.userId, lease.threadId, readyText(lease));
    if (!delivered) void end(lease, 'wake-failed');
  }

  /** Remove a reservation whose device is gone, and give its place away. */
  function finish(lease: DeviceLease, reason: LeaseEndReason): void {
    if (!book.apply(lease, 'gone')) return;
    deps.released(lease.serial);
    deps.onEnded(reason);
    placeFreed();
  }

  async function waitUntilGone(lease: DeviceLease): Promise<void> {
    const killAt = deps.now() + STOP_LIMIT_MS;
    const avd = lease.avd ?? '';
    await deps.stop(lease.serial);
    // Not online yet, or it did not answer: its process is all there is to stop.
    while (deps.now() < killAt + STOP_LIMIT_MS) {
      const listed = await book.devices();
      const online = listed.isErr() || listed.value.some(({ serial }) => serial === lease.serial);
      const { pid } = lease;
      const alive = pid !== null && deps.alive(pid, avd);
      if (!alive && !online) return;
      const late = deps.now() >= killAt;
      if (alive && pid !== null && (late || !online)) deps.kill(pid, late);
      await deps.sleep(POLL_MS);
    }
  }

  /** End a reservation; an emulator funny started for it is stopped first. */
  function end(lease: DeviceLease, reason: LeaseEndReason): Promise<void> {
    const stopping = stops.get(lease.serial);
    if (stopping) return stopping;
    if (!book.apply(lease, 'end')) return Promise.resolve();
    return stopReleased(lease, reason);
  }

  function stopReleased(lease: DeviceLease, reason: LeaseEndReason): Promise<void> {
    const gone = lease.origin === 'agent' ? waitUntilGone(lease) : Promise.resolve();
    const stopped = gone.then(() => {
      stops.delete(lease.serial);
      finish(lease, reason);
    });
    stops.set(lease.serial, stopped);
    return stopped;
  }

  /** Go on with a boot or a stop the previous runner left halfway. */
  function continueLease(lease: DeviceLease): void {
    if (lease.state === 'releasing' && !stops.has(lease.serial)) {
      void stopReleased(lease, 'stopped');
    }
    if (lease.state === 'starting' && !boots.has(lease.serial)) {
      // The call that started it died with the old runner, so its thread must be told.
      lease.wake = true;
      void boot(lease, null);
    }
  }

  return { boot, bootOf: (serial: string) => boots.get(serial), end, finish, continueLease };
}

export type LeaseEmulators = ReturnType<typeof createLeaseEmulators>;

/** What an agent must know of the emulator it was given. */
export function readyText({ serial, avd }: Pick<DeviceLease, 'serial' | 'avd'>): string {
  if (isIosSimulator(serial)) {
    return (
      `Your iOS simulator is ready: ${serial}${avd ? ` (${avd})` : ''}. It is reserved for this ` +
      `thread. In a shell always name it: xcrun simctl … ${serial} …. Call device_stop when you are ` +
      'done: other threads may be waiting.'
    );
  }
  return (
    `Your Android emulator is ready: ${serial}${avd ? ` (${avd})` : ''}. It is reserved for this ` +
    `thread. In a shell always name it: adb -s ${serial} …. Call device_stop when you are done: ` +
    'other threads may be waiting.'
  );
}

const bootFailedText = (error: DeviceToolError) =>
  `Your emulator did not start: ${error.message}\nYour place in line was given to the next ` +
  'thread. Call device_start to try again.';
