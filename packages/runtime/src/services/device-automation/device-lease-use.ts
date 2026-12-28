/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 * @domain depends: device-lease-book, device-lease-emulators
 *
 * Which device a call of an agent acts on (openspec `device-emulator-queue`): one
 * reserved for its thread, or a free one, which it reserves. A device of another
 * thread is refused with that thread's name.
 */

import { isIosPhone } from '@funny/shared/ios-device';
import { err, ok, type Result } from 'neverthrow';

import type { ConnectedDevice, DeviceToolError } from './device-adb.js';
import {
  isEmulator,
  leaseError,
  type Book,
  type DeviceLeaseDeps,
  type LeaseOwner,
} from './device-lease-book.js';
import type { LeaseEmulators } from './device-lease-emulators.js';
import type { DeviceLease } from './device-lease-store.js';
import { isSameDevice, onePerPhone } from './phone-identity.js';

export function createLeaseUse(deps: DeviceLeaseDeps, book: Book, emulators: LeaseEmulators) {
  async function inUse(lease: DeviceLease): Promise<DeviceToolError> {
    return leaseError(
      'device-in-use',
      `${lease.serial} is being used by the thread "${await book.titleOf(lease.threadId)}". ` +
        'Nothing was done. Call device_start to get an emulator of your own, or a place in line for one.',
    );
  }

  /** The serial the thread uses, or the phone's other one when that connection ended. */
  function touch(lease: DeviceLease, online: ConnectedDevice[]): string {
    lease.activeAt = deps.now();
    if (!online.some(({ serial }) => serial === lease.serial)) {
      lease.serial = online.find((device) => isSameDevice(device, lease))?.serial ?? lease.serial;
    }
    return lease.serial;
  }

  /** The device of a call that names none. */
  async function pickDevice(
    threadId: string,
    online: ConnectedDevice[],
  ): Promise<Result<string, DeviceToolError>> {
    const own = book.holds(threadId);
    const usable = own.filter((lease) => online.some((d) => isSameDevice(d, lease)));
    if (usable.length > 0) {
      const recent = usable.reduce((a, b) => (b.activeAt > a.activeAt ? b : a));
      return ok(recent.serial);
    }
    if (own.length > 0) return err(await goneOrStarting(own[0]));
    // An iPhone is only used by a thread that asked for one.
    const free = onePerPhone(online).filter(
      (device) => !book.leaseOn(device.serial) && !isIosPhone(device.serial),
    );
    if (free.length === 1) return ok(free[0].serial);
    if (free.length > 1) {
      const list = free.map((device) => `- ${device.serial}`).join('\n');
      return err(leaseError('ambiguous-device', `Several devices are free; pass serial:\n${list}`));
    }
    const taken = book.leases.find((lease) => online.some((d) => isSameDevice(d, lease)));
    if (taken) return err(await inUse(taken));
    return err(
      leaseError(
        'no-device',
        'No online device found. Start an AVD with device_start (check device_list for available AVDs), or ask the user for a phone with device_connect_phone.',
      ),
    );
  }

  /** The thread's own device is not online: still booting, or it exited. */
  async function goneOrStarting(lease: DeviceLease): Promise<DeviceToolError> {
    if (lease.state === 'starting') {
      return leaseError(
        'no-device',
        `${lease.serial} is still booting; end your turn or try again.`,
      );
    }
    if (lease.pid === null || deps.alive(lease.pid, lease.avd ?? '')) {
      return leaseError('no-device', `${lease.serial} is not online right now; try again.`);
    }
    const text = book.exitText(lease);
    emulators.finish(lease, 'exited');
    return leaseError('no-device', `${text}\nCall device_start to get another.`);
  }

  async function useDevice(
    who: LeaseOwner,
    asked: string | undefined,
  ): Promise<Result<string, DeviceToolError>> {
    const notice = book.takeNotice(who.threadId);
    if (notice) {
      return err(leaseError('no-device', `${notice}\nCall device_start to get another.`));
    }
    const listed = await book.devices();
    if (listed.isErr()) return err(listed.error);
    const online = listed.value.filter((device) => device.state === 'device');
    const picked = asked ? ok<string>(asked) : await pickDevice(who.threadId, online);
    if (picked.isErr()) return picked;
    const serial = picked.value;
    const lease = book.leaseOn(serial);
    if (lease) {
      if (lease.threadId !== who.threadId) return err(await inUse(lease));
      if (!online.some((device) => isSameDevice(device, lease))) {
        return err(await goneOrStarting(lease));
      }
      return ok(touch(lease, online));
    }
    if (!online.some((device) => device.serial === serial)) {
      return err(leaseError('no-device', `${serial} is not online. See device_list.`));
    }
    const other = isEmulator(serial) ? book.emulatorOf(who.threadId) : undefined;
    if (other) {
      return err(
        leaseError(
          'invalid-arguments',
          `Your thread already has ${other.serial}. Call device_stop before you use another emulator.`,
        ),
      );
    }
    const avd = isEmulator(serial) ? await deps.avdOf(serial) : null;
    book.reserve(who, { serial, avd, origin: 'user', state: 'ready', wake: false });
    return ok(serial);
  }

  async function stopFor(
    threadId: string,
    asked: string | undefined,
  ): Promise<Result<string, DeviceToolError>> {
    const own = book.holds(threadId);
    const lease = asked ? book.leaseOn(asked) : (book.emulatorOf(threadId) ?? own[0]);
    if (lease && lease.threadId !== threadId) return err(await inUse(lease));
    if (lease) {
      await emulators.end(lease, 'stopped');
      return ok(
        lease.origin === 'agent'
          ? `Stopped emulator ${lease.serial}.`
          : `${lease.serial} is free for other threads. It keeps running: the user started it.`,
      );
    }
    if (!asked && book.leaveLine(threadId)) return ok('Your thread left the line for an emulator.');
    return err(
      leaseError(
        'invalid-arguments',
        asked
          ? `${asked} was not started for your thread, so it was not stopped.`
          : 'Your thread has no device to stop.',
      ),
    );
  }

  return { use: useDevice, stop: stopFor };
}
