/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * The reservations and the line, in one file of the runner's data directory, so
 * a restart forgets neither (openspec `device-emulator-queue`, D1). Written
 * whole to a temporary file and renamed: a crash leaves the old or the new one.
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { join } from 'path';

import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { z } from 'zod';

import { DATA_DIR } from '../../lib/data-dir.js';
import { log } from '../../lib/logger.js';
import { LEASE_STATES } from './device-lease-state.js';
import { PHONE_REQUEST_STATES } from './phone-request-state.js';

const leaseSchema = z.object({
  threadId: z.string(),
  userId: z.string(),
  serial: z.string(),
  /** The phone's own serial, the same by USB and by Wi-Fi; null for an emulator. */
  hardwareId: z.string().nullable().default(null),
  /** The AVD of an emulator; null for a phone. */
  avd: z.string().nullable(),
  /** `agent`: funny started it for the thread and stops it. `user`: only lent. */
  origin: z.enum(['agent', 'user']),
  pid: z.number().nullable(),
  state: z.enum(LEASE_STATES),
  since: z.number(),
  /** The last time its thread worked or used the device. */
  activeAt: z.number(),
  /** The thread's agent ended its turn: tell it when the emulator boots, or why it did not. */
  wake: z.boolean(),
});

const waiterSchema = z.object({
  threadId: z.string(),
  userId: z.string(),
  avd: z.string(),
  headless: z.boolean().optional(),
  since: z.number(),
});

const phoneRequestSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  userId: z.string(),
  /** What the agent wants the phone for. */
  reason: z.string().nullable(),
  state: z.enum(PHONE_REQUEST_STATES),
  createdAt: z.number(),
  settledAt: z.number().nullable(),
  /** The phone it got. */
  serial: z.string().nullable(),
  model: z.string().nullable(),
});

const stateSchema = z.object({
  leases: z.array(leaseSchema),
  waiters: z.array(waiterSchema),
  /** Threads that asked for a phone, oldest first. A book from before them has none. */
  phoneRequests: z.array(phoneRequestSchema).default([]),
  /** Devices funny put its gesture helper app on, by a phone's own serial. */
  helperDevices: z.array(z.string()).default([]),
  /** What a thread's next device call says, by thread: why its device is gone. */
  notices: z.record(z.string(), z.string()),
});

export type DeviceLease = z.infer<typeof leaseSchema>;
export type DeviceWaiter = z.infer<typeof waiterSchema>;
export type PhoneRequest = z.infer<typeof phoneRequestSchema>;
export type LeaseBook = z.infer<typeof stateSchema>;

export const emptyBook = (): LeaseBook => ({
  leases: [],
  waiters: [],
  phoneRequests: [],
  helperDevices: [],
  notices: {},
});

export interface LeaseStore {
  load(): LeaseBook;
  save(book: LeaseBook): void;
}

/** A file that is missing or unreadable is an empty book: running emulators then count as the user's. */
export function fileLeaseStore(file = join(DATA_DIR, 'device-leases.json')): LeaseStore {
  return {
    load() {
      if (!existsSync(file)) return emptyBook();
      try {
        const parsed = parseStoredJson(stateSchema, readFileSync(file, 'utf8'), file);
        return parsed.ok ? parsed.value : emptyBook();
      } catch {
        return emptyBook();
      }
    },
    save(book) {
      const tmp = `${file}.tmp`;
      try {
        writeFileSync(tmp, JSON.stringify(book, null, 2), { mode: 0o600 });
        renameSync(tmp, file);
      } catch (error) {
        // The book in memory stays right; only a restart would read an older one.
        log.error('Could not save the device reservations', {
          namespace: 'device-leases',
          error: errorMessage(error),
        });
      }
    },
  };
}
