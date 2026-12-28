/**
 * Connecting a physical Android phone to a runner (openspec
 * `device-connect-phone`): the phones adb sees and cannot use, and the pairing
 * over Wi-Fi the Device panel starts and follows. Browser-safe.
 */
import { z } from 'zod';

import { addressScope } from './lib/network-address.js';

/** Why a phone adb lists cannot be used. The client has the words. */
export type PhoneProblemKind = 'unauthorized' | 'offline' | 'no-permissions' | 'other';

export type PhoneTransport = 'usb' | 'wifi';

export interface PhoneProblem {
  serial: string;
  transport: PhoneTransport;
  problem: PhoneProblemKind;
}

/** How a phone is connected: over Wi-Fi its serial is an address or the name it announced. */
export function phoneTransport(serial: string): PhoneTransport {
  return /\._adb(-tls-connect)?\._tcp|:\d+$/.test(serial) ? 'wifi' : 'usb';
}

/** 10/8, 172.16/12, 192.168/16, 169.254/16 and the shared 100.64/10 (Tailscale). */
const PHONE_V4 =
  /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
/** The cloud metadata services' address, inside the link-local range. */
const METADATA_V4 = '169.254.169.254';

function isPhoneV4(ip: string): boolean {
  // A leading zero is refused: the resolver would read "010" as octal.
  const canonical = ip.split('.').every((part) => String(Number(part)) === part);
  return canonical && addressScope(ip) !== null && PHONE_V4.test(ip) && ip !== METADATA_V4;
}

function isPhoneV6(ip: string): boolean {
  const scope = addressScope(ip);
  // Unique local (fc00::/7), but for the metadata service's own; or link-local (fe80::/10).
  return /^f[cd][0-9a-f]{2}:/i.test(ip)
    ? scope === 'private'
    : /^fe[89ab][0-9a-f]:/i.test(ip) && scope !== null;
}

/**
 * Whether `address` is an IP and a port a phone on the user's own network can
 * have. No host name, no public address and no loopback: the route must not be
 * a way to make the runner dial anything else.
 */
export function isPhoneAddress(address: string): boolean {
  const match =
    /^(?:(\d{1,3}(?:\.\d{1,3}){3})|\[([0-9a-f:.]+(?:%[\w.-]{1,32})?)\]):([1-9]\d{0,4})$/i.exec(
      address,
    );
  if (!match || Number(match[3]) > 65_535) return false;
  if (match[1]) return isPhoneV4(match[1]);
  return match[2] !== undefined && isPhoneV6(match[2]);
}

const phoneAddressSchema = z
  .string()
  .trim()
  .max(120)
  .refine(isPhoneAddress, 'an IP address and port of a private network');

export const phonePairingStartSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('qr') }),
  z.object({
    method: z.literal('code'),
    /** Where the phone waits for the code ("Pair device with pairing code"). */
    address: phoneAddressSchema,
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'six digits'),
    /**
     * Where the phone listens afterwards (the Wireless debugging screen), which is
     * another port. Only needed when the network hides the phone's announcement.
     */
    connectAddress: phoneAddressSchema.optional(),
  }),
]);

export type PhonePairingStart = z.input<typeof phonePairingStartSchema>;
export type PhonePairingMethod = PhonePairingStart['method'];

export type PhonePairingState =
  | 'waiting'
  | 'pairing'
  | 'connecting'
  | 'connected'
  | 'expired'
  | 'failed'
  | 'cancelled';

/**
 * - `rejected`: the phone refused the code, or closed its pairing screen.
 * - `unreachable`: nothing answered at its address.
 * - `not-connected`: paired, and the phone did not come online afterwards.
 */
export type PhonePairingFailure = 'rejected' | 'unreachable' | 'not-connected';

/** A pairing as its owner may read it: never the code or the password. */
export interface PhonePairing {
  id: string;
  method: PhonePairingMethod;
  state: PhonePairingState;
  /** Set when `failed`. */
  failure?: PhonePairingFailure;
  /** Set when `connected`. */
  serial?: string;
  model?: string;
}

/** The answer to starting one. `qr` is given here and never again. */
export interface PhonePairingStarted {
  pairing: PhonePairing;
  qr?: string;
}

/** A phone on the network that shows a pairing code now. */
export interface DiscoveredPhone {
  name: string;
  address: string;
}

export interface PhonePairingOverview {
  /** The caller's last pairing; null when there is none (the runner may have restarted). */
  pairing: PhonePairing | null;
  /** Whether this runner can find phones on its network. */
  discovery: boolean;
  /** The runner's computer, which the phone must reach. */
  host: string;
  phones: DiscoveredPhone[];
  /** Something is plugged in by USB that the computer cannot read. A runner from before it says nothing. */
  usbUnreadable?: boolean;
}

/** A phone that was connected to this runner. */
export interface KnownPhone {
  /** Its hardware serial, the same by USB and by Wi-Fi. */
  id: string;
  model: string | null;
  /** When it last came online (ms). */
  lastConnectedAt: number;
  connected: boolean;
  /** Absent from an older runner, which asks nothing. */
  helper?: PhoneHelperState;
}

/**
 * The helper app that reads a phone's screen faster, which stays on it only with
 * the user's yes:
 * - `unasked`: the user has not answered.
 * - `installing`: it waits for the phone, where Google Play Protect may ask.
 * - `failed`: the user said yes, and it did not get on the phone.
 */
export type PhoneHelperState = 'unasked' | 'declined' | 'installing' | 'failed' | 'kept';

/** The user's answer about a phone; `keep: false` also takes the app off. */
export const phoneHelperBodySchema = z.object({ keep: z.boolean() });

/**
 * - `not-found`: the phone does not announce itself (Wireless debugging is off,
 *   or it is on another network).
 * - `not-connected`: it does, and did not come online.
 */
export type PhoneReconnectAnswer =
  | { state: 'connected'; serial: string }
  | { state: 'not-found' }
  | { state: 'not-connected' };

export type PhoneRequestState = 'pending' | 'connected' | 'declined' | 'expired' | 'cancelled';

/** An agent's request for a phone, as its thread's owner reads it. */
export interface PhoneRequestView {
  id: string;
  threadId: string;
  reason: string | null;
  state: PhoneRequestState;
  /** When it expires unanswered (ms). */
  expiresAt: number;
  /** The phone it got, when `connected`. */
  serial: string | null;
  model: string | null;
}
