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
 * reservation, a while after the user's last zoom in the Device panel, or when a
 * phone that was unplugged first comes back.
 */

import type { ConnectedDevice } from './device-adb.js';
import type { Book, DeviceLeaseDeps } from './device-lease-book.js';

/** How long the helper stays after the user's last gesture in the panel, which reserves nothing. */
export const PANEL_KEEP_MS = 5 * 60_000;

const idOf = (device: Pick<ConnectedDevice, 'serial' | 'hardwareId'>) =>
  device.hardwareId ?? device.serial;

export function createGestureHelpers(deps: DeviceLeaseDeps, book: Book) {
  /** Devices it is being taken off now. */
  const removing = new Set<string>();
  /** Until when the user's own gestures keep it on a phone, by device id. */
  const keptUntil = new Map<string, number>();

  const inUse = (device: Pick<ConnectedDevice, 'serial' | 'hardwareId'>) =>
    Boolean(book.leaseOn(device.serial)) || (keptUntil.get(idOf(device)) ?? 0) > deps.now();

  /** Note that funny puts it on this device. False when it was there, or adb does not say. */
  async function noteInstall(serial: string, id: string): Promise<boolean> {
    // One that was there is the user's; when adb does not say, it is left alone too.
    if ((await deps.gestureHelper.installed(serial)) !== false) return false;
    if (!book.helperDevices.includes(id)) {
      book.helperDevices.push(id);
      book.save();
    }
    return true;
  }

  return {
    /** The panel's gestures keep it on some phone: somebody must take it off later. */
    kept: () => keptUntil.size > 0,

    /** Call before a gesture of the user in the panel, on any phone, reserved or not. */
    async beforePanelGesture(serial: string): Promise<boolean> {
      const listed = await book.devices();
      const device = listed.unwrapOr([]).find((one) => one.serial === serial);
      if (!device || book.leaseOn(serial)?.origin === 'agent') return false;
      keptUntil.set(idOf(device), deps.now() + PANEL_KEEP_MS);
      return noteInstall(serial, idOf(device));
    },

    /** Call before a gesture. Answers whether this one puts the helper on the device. */
    async beforeGesture(serial: string): Promise<boolean> {
      const lease = book.leaseOn(serial);
      // An emulator started for the agent keeps nothing.
      if (!lease || lease.origin === 'agent') return false;
      return noteInstall(serial, lease.hardwareId ?? lease.serial);
    },

    /** Take it off the connected devices nobody holds. */
    async tidy(devices: readonly ConnectedDevice[]): Promise<void> {
      for (const [id, until] of keptUntil) if (until <= deps.now()) keptUntil.delete(id);
      if (book.helperDevices.length === 0) return;
      const free = devices.filter(
        (device) =>
          device.state === 'device' &&
          book.helperDevices.includes(idOf(device)) &&
          !removing.has(idOf(device)) &&
          !inUse(device),
      );
      await Promise.all(
        free.map(async (device) => {
          const id = idOf(device);
          if (removing.has(id)) return;
          removing.add(id);
          const removed = await deps.gestureHelper.remove(device.serial);
          removing.delete(id);
          // A thread or the user that took the device meanwhile may have put it back.
          if (!removed || inUse(device)) return;
          const index = book.helperDevices.indexOf(id);
          if (index >= 0) book.helperDevices.splice(index, 1);
          book.save();
        }),
      );
    },
  };
}
