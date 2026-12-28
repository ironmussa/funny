/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 * @domain depends: device-lease-book
 *
 * The helper app two-finger gestures put on a device (openspec
 * `agent-device-engine`, D5). The book remembers the devices funny put it on, so
 * it is taken off again when nobody holds the device: at the end of the
 * reservation, or when a phone that was unplugged first comes back.
 */

import type { ConnectedDevice } from './device-adb.js';
import type { Book, DeviceLeaseDeps } from './device-lease-book.js';

const idOf = (device: Pick<ConnectedDevice, 'serial' | 'hardwareId'>) =>
  device.hardwareId ?? device.serial;

export function createGestureHelpers(deps: DeviceLeaseDeps, book: Book) {
  /** Devices it is being taken off now. */
  const removing = new Set<string>();

  return {
    /** Call before a gesture. Answers whether this one puts the helper on the device. */
    async beforeGesture(serial: string): Promise<boolean> {
      const lease = book.leaseOn(serial);
      // An emulator started for the agent keeps nothing.
      if (!lease || lease.origin === 'agent') return false;
      // One that was there is the user's; when adb does not say, it is left alone too.
      if ((await deps.gestureHelper.installed(serial)) !== false) return false;
      const id = lease.hardwareId ?? lease.serial;
      if (!book.helperDevices.includes(id)) {
        book.helperDevices.push(id);
        book.save();
      }
      return true;
    },

    /** Take it off the connected devices nobody holds. */
    async tidy(devices: readonly ConnectedDevice[]): Promise<void> {
      if (book.helperDevices.length === 0) return;
      const free = devices.filter(
        (device) =>
          device.state === 'device' &&
          book.helperDevices.includes(idOf(device)) &&
          !removing.has(idOf(device)) &&
          !book.leaseOn(device.serial),
      );
      await Promise.all(
        free.map(async (device) => {
          const id = idOf(device);
          if (removing.has(id)) return;
          removing.add(id);
          const removed = await deps.gestureHelper.remove(device.serial);
          removing.delete(id);
          // A thread that took the device meanwhile may have put it back.
          if (!removed || book.leaseOn(device.serial)) return;
          const index = book.helperDevices.indexOf(id);
          if (index >= 0) book.helperDevices.splice(index, 1);
          book.save();
        }),
      );
    },
  };
}
