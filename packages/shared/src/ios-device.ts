/**
 * How funny names an iPhone, an iPad or an iOS simulator (openspec
 * `ios-devices`): by its UDID, where an Android device has its adb serial. Their
 * shapes never meet, so the name alone says what a device is. Browser-safe.
 */

/** A simulator's UDID is a UUID. */
const SIMULATOR_UDID = /^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i;
/** A device's: 8 and 16 hexadecimal digits, or the 40 of the ones before 2018. */
const PHYSICAL_UDID = /^([0-9A-F]{8}-[0-9A-F]{16}|[0-9A-F]{40})$/i;

export const isIosSimulator = (serial: string): boolean => SIMULATOR_UDID.test(serial);

/** A physical iPhone or iPad. */
export const isIosPhone = (serial: string): boolean => PHYSICAL_UDID.test(serial);

export const isIosDevice = (serial: string): boolean =>
  isIosSimulator(serial) || isIosPhone(serial);

/** A simulator of the runner's Xcode, running or not. */
export interface IosSimulator {
  udid: string;
  /** Its name and system, the same for no other: what an agent and the panel start it by. */
  label: string;
  state: 'booted' | 'shutdown' | 'changing';
}
