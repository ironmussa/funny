/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 *
 * When two devices adb lists are one phone (openspec `device-connect-phone`,
 * D7). A phone has one adb serial by USB and another by Wi-Fi, so its hardware
 * serial (`known-phones.ts` reads it) is what tells phones apart.
 */

import { phoneTransport } from '@funny/shared/phone-connect';

import type { ConnectedDevice } from './device-adb.js';

export interface DeviceIdentity {
  serial: string;
  /** The phone's own serial; absent on an emulator, or when it could not be read. */
  hardwareId?: string | null;
}

export function isSameDevice(a: DeviceIdentity, b: DeviceIdentity): boolean {
  return a.hardwareId && b.hardwareId ? a.hardwareId === b.hardwareId : a.serial === b.serial;
}

/** The devices with each phone once: the connection that works, by USB when both do. */
export function onePerPhone(devices: readonly ConnectedDevice[]): ConnectedDevice[] {
  const byUsb = (device: ConnectedDevice) => phoneTransport(device.serial) === 'usb';
  return devices.filter((device, index) => {
    if (!device.hardwareId) return true;
    const same = devices.filter((other) => other.hardwareId === device.hardwareId);
    const online = same.filter(({ state }) => state === 'device');
    const usable = online.length > 0 ? online : same;
    return (usable.find(byUsb) ?? usable[0]) === devices[index];
  });
}
