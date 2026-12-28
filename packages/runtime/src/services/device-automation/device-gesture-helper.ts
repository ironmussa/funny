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
 * phone that was unplugged first comes back. On a phone it stays when the user
 * said so in the panel (D11): each install may make Google Play Protect ask on
 * the phone, so one yes and one install are better than one per reservation.
 */

import type { PhoneHelperState } from '@funny/shared/phone-connect';

import type { ConnectedDevice } from './device-adb.js';
import { type Book, type DeviceLeaseDeps, isEmulator } from './device-lease-book.js';

/** How long the helper stays after the user's last gesture in the panel, which reserves nothing. */
export const PANEL_KEEP_MS = 5 * 60_000;

/** `busy`: it is being installed now. `away`: the phone is not connected. */
export type HelperRefusal = 'busy' | 'away';

const idOf = (device: Pick<ConnectedDevice, 'serial' | 'hardwareId'>) =>
  device.hardwareId ?? device.serial;

export function createGestureHelpers(deps: DeviceLeaseDeps, book: Book) {
  /** Devices it is being taken off now. */
  const removing = new Set<string>();
  /** Until when the user's own gestures keep it on a phone, by device id. */
  const keptUntil = new Map<string, number>();

  /** Phones it is being installed on, and where the last try failed, by phone id. */
  const installing = new Set<string>();
  const failed = new Set<string>();
  const keeps = (id: string) => installing.has(id) || deps.gestureHelper.answer(id) === 'kept';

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

  function forgetNote(id: string): void {
    const index = book.helperDevices.indexOf(id);
    if (index < 0) return;
    book.helperDevices.splice(index, 1);
    book.save();
  }

  const online = async (phoneId: string) =>
    (await book.devices())
      .unwrapOr([])
      .find((device) => idOf(device) === phoneId && device.state === 'device');

  /** Its note stays until the phone has it for good, so a try that fails leaves nothing. */
  async function install(serial: string, phoneId: string): Promise<void> {
    await noteInstall(serial, phoneId);
    await deps.gestureHelper.install(serial);
    if ((await deps.gestureHelper.installed(serial)) !== true) {
      failed.add(phoneId);
      return;
    }
    deps.gestureHelper.setAnswer(phoneId, 'kept');
    forgetNote(phoneId);
  }

  return {
    state(phoneId: string): PhoneHelperState {
      if (installing.has(phoneId)) return 'installing';
      if (failed.has(phoneId)) return 'failed';
      return deps.gestureHelper.answer(phoneId) ?? 'unasked';
    },

    /** The user wants it on this phone. Answers once it started: they may have to accept it there. */
    async keep(phoneId: string): Promise<HelperRefusal | null> {
      if (installing.has(phoneId)) return 'busy';
      installing.add(phoneId);
      failed.delete(phoneId);
      const device = await online(phoneId);
      if (!device) {
        installing.delete(phoneId);
        return 'away';
      }
      void install(device.serial, phoneId).finally(() => installing.delete(phoneId));
      return null;
    },

    /** The user does not want it. One they kept is taken off now, or when the phone is back. */
    async drop(phoneId: string): Promise<HelperRefusal | null> {
      if (installing.has(phoneId)) return 'busy';
      const kept = keeps(phoneId);
      failed.delete(phoneId);
      deps.gestureHelper.setAnswer(phoneId, 'declined');
      if (!kept) return null;
      if (!book.helperDevices.includes(phoneId)) {
        book.helperDevices.push(phoneId);
        book.save();
      }
      const device = await online(phoneId);
      if (device && (await deps.gestureHelper.remove(device.serial))) forgetNote(phoneId);
      return null;
    },

    /** A read never puts it on a phone: there, only when the phone has it. */
    async mayReadWithEngine(serial: string): Promise<boolean> {
      if (isEmulator(serial)) return true;
      const installed = await deps.gestureHelper.installed(serial);
      const id = book.leaseOn(serial)?.hardwareId;
      // Taken off on the phone itself: that is the user's answer now.
      if (installed === false && id && deps.gestureHelper.answer(id) === 'kept') {
        deps.gestureHelper.setAnswer(id, 'declined');
      }
      return installed === true;
    },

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
          !keeps(idOf(device)) &&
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
          if (removed && !inUse(device) && !keeps(id)) forgetNote(id);
        }),
      );
    },
  };
}
