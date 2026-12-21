/**
 * What the Device panel can change on a running Android emulator through its
 * console (`runtime/services/device-automation/emulator-controls.ts`): turn the
 * screen, save and restore its state, and slow its network down. A physical
 * phone has no console, so the panel offers none of this for one.
 */
import { z } from 'zod';

import { parseStoredJson } from './json-validation.js';

/**
 * Network profiles, from no limit to the slowest. `speed` and `delay` are the
 * console's own presets; `downloadBps` and `maxLatencyMs` are what
 * `network status` reports for them (0 is no limit), so the panel can show
 * which profile is on.
 */
export const NETWORK_PROFILES = {
  full: { speed: 'full', delay: 'none', downloadBps: 0, maxLatencyMs: 0 },
  lte: { speed: 'lte', delay: 'none', downloadBps: 173_000_000, maxLatencyMs: 0 },
  umts: { speed: 'umts', delay: 'umts', downloadBps: 384_000, maxLatencyMs: 200 },
  edge: { speed: 'edge', delay: 'edge', downloadBps: 473_600, maxLatencyMs: 400 },
  gprs: { speed: 'gprs', delay: 'gprs', downloadBps: 57_600, maxLatencyMs: 200 },
} as const;

export type NetworkProfile = keyof typeof NETWORK_PROFILES;

// SAFETY: the keys of NETWORK_PROFILES, which is not empty.
export const NETWORK_PROFILE_IDS = Object.keys(NETWORK_PROFILES) as [
  NetworkProfile,
  ...NetworkProfile[],
];

/**
 * A snapshot name goes into a console command line, so it is a plain token:
 * no space and no line break can reach the console.
 */
export const snapshotNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/, 'letters, digits, "_", "." or "-"');

const serial = z.string().trim().min(1).max(200);

export const emulatorControlBodySchema = z.discriminatedUnion('action', [
  z.object({ serial, action: z.literal('rotate') }),
  z.object({ serial, action: z.literal('network'), profile: z.enum(NETWORK_PROFILE_IDS) }),
  z.object({ serial, action: z.literal('snapshot-save'), name: snapshotNameSchema }),
  z.object({ serial, action: z.literal('snapshot-load'), name: snapshotNameSchema }),
  z.object({ serial, action: z.literal('snapshot-delete'), name: snapshotNameSchema }),
]);

export type EmulatorControlBody = z.infer<typeof emulatorControlBodySchema>;

export interface EmulatorSnapshot {
  name: string;
  /** When it was saved, as the emulator reports it (`YYYY-MM-DD HH:MM:SS`, its local time). */
  savedAt: string;
}

/** What the panel shows about a running emulator. */
export interface EmulatorState {
  /** The profile its network matches, or `custom` when it matches none. */
  network: NetworkProfile | 'custom';
  snapshots: EmulatorSnapshot[];
}

/** How an emulator starts, beyond which AVD (the panel's menu beside Start). */
export interface EmulatorStartOptions {
  /** No window of its own: it is seen in funny only. */
  headless?: boolean;
  /** Keep its state when it stops, and start from it next time. */
  saveState?: boolean;
  /** Start from scratch, ignoring the saved state (it is kept). */
  coldBoot?: boolean;
  /** Erase the device's data: it starts as a new phone. */
  wipeData?: boolean;
}

/** The start options the panel keeps on the device for every start. */
export interface EmulatorStartPreferences {
  /** No window of its own on the runner's screen: it is seen in funny only. */
  headless: boolean;
  /** Keep the emulator's state when it stops, and start from it next time. */
  saveState: boolean;
}

const startPreferencesSchema = z.object({
  headless: z.boolean().catch(false),
  saveState: z.boolean().catch(false),
});

/** Saved preferences from their JSON text, or null when there are none or they are not readable. */
export function parseStartPreferences(text: string | null): EmulatorStartPreferences | null {
  if (!text) return null;
  const saved = parseStoredJson(startPreferencesSchema, text, 'emulator start preferences');
  return saved.ok ? saved.value : null;
}
