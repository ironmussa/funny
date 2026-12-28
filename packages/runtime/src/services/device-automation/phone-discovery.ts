/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 * @domain depends: device-adb
 *
 * The phones that announce themselves on the runner's network, as adb's own
 * discovery sees them (`adb mdns`). A phone announces `_adb-tls-pairing` while
 * it shows a pairing code or scanned a QR code, and `_adb-tls-connect` while
 * Wireless debugging is on.
 */

import { type DiscoveredPhone, isPhoneAddress } from '@funny/shared/phone-connect';

import type { runAdb } from './device-adb.js';

const MDNS_TIMEOUT_MS = 5_000;

export interface PhoneAnnouncement extends DiscoveredPhone {
  kind: 'pairing' | 'connect';
}

/** `<name> <service> <address>`; a renamed duplicate has a space in its name ("… (2)"). */
const SERVICE_LINE = /^(\S.*?)\s+_adb-tls-(pairing|connect)\._tcp\.?\s+(\S+)$/;

/**
 * Parse `adb mdns services`. A line it does not know is skipped, and so is an
 * address outside the private ranges: anyone on the network can announce one.
 */
export function parseMdnsServices(stdout: string): PhoneAnnouncement[] {
  const found: PhoneAnnouncement[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = SERVICE_LINE.exec(line.trim());
    if (!match) continue;
    const [, name = '', kind, address = ''] = match;
    if (!isPhoneAddress(address)) continue;
    found.push({ name, kind: kind === 'pairing' ? 'pairing' : 'connect', address });
  }
  return found;
}

/** What announces itself now; nothing when adb cannot tell. */
export async function phoneAnnouncements(
  adb: typeof runAdb,
  signal?: AbortSignal,
): Promise<PhoneAnnouncement[]> {
  const listed = await adb(['mdns', 'services'], { timeoutMs: MDNS_TIMEOUT_MS, signal });
  return listed.map(parseMdnsServices).unwrapOr([]);
}

/** Whether adb can discover phones here. An older adb, or one without a daemon, says so. */
export async function canDiscoverPhones(adb: typeof runAdb): Promise<boolean> {
  const checked = await adb(['mdns', 'check'], { timeoutMs: MDNS_TIMEOUT_MS });
  return checked.map((out) => /mdns daemon version/i.test(out)).unwrapOr(false);
}
