/**
 * A pretend machine for the device reservations: emulators that boot, exit and
 * stop, a clock the test moves, and threads whose state it sets.
 */
import { errAsync, okAsync } from 'neverthrow';

import type { ConnectedDevice } from '../../services/device-automation/device-adb.js';
import {
  type DeviceLeaseDeps,
  isEmulator,
  type LeaseEndReason,
  type LeaseThread,
} from '../../services/device-automation/device-lease-book.js';
import { emptyBook, type LeaseBook } from '../../services/device-automation/device-lease-store.js';
import { createDeviceLeases } from '../../services/device-automation/device-leases.js';

interface Machine {
  avd: string;
  pid: number | null;
  bootsAt: number;
  /** A phone's own serial, the same by USB and by Wi-Fi. */
  hardwareId?: string;
}

export const BOOT_MS = 30_000;

export class DeviceLeaseWorld {
  now = 1_000_000;
  limit = 1;
  /** Everything adb lists: emulators and phones (`avd: ''`), by serial. */
  machines = new Map<string, Machine>();
  threads = new Map<string, LeaseThread['activity'] | 'unknown'>();
  wakes: { threadId: string; text: string }[] = [];
  ended: LeaseEndReason[] = [];
  /** How each request for a phone ended. */
  phoneOutcomes: string[] = [];
  waits: number[] = [];
  lineLengths: number[] = [];
  /** AVDs whose emulator exits as it starts. */
  broken = new Set<string>();
  /** Runs while an emulator's process starts, before its pid is known. */
  onStart?: () => void;
  wakeFails = false;
  adbDown = false;
  /** The iOS simulators of a Mac: UDID by label. */
  simulators = new Map<string, string>();
  released: string[] = [];
  /** Devices with the helper app of two-finger gestures. */
  helpers = new Set<string>();
  /** What the user said about keeping it, by a phone's own serial. */
  helperAnswers = new Map<string, 'kept' | 'declined'>();
  /** The user accepts it on the phone, once this ends. */
  acceptsHelper = true;
  installing: Promise<void> = Promise.resolve();
  saved: LeaseBook = emptyBook();
  private pid = 100;
  private sleepers: { at: number; wake: () => void }[] = [];

  deps(): DeviceLeaseDeps {
    return {
      store: {
        load: () => structuredClone(this.saved),
        save: (book) => (this.saved = structuredClone(book)),
      },
      now: () => this.now,
      sleep: (ms) =>
        new Promise((wake) => {
          this.sleepers.push({ at: this.now + ms, wake });
        }),
      devices: () =>
        this.adbDown
          ? errAsync({ code: 'command-failed', message: 'adb is down' })
          : okAsync(this.connected()),
      avdOf: async (serial) => this.machines.get(serial)?.avd ?? null,
      booted: async (serial) => (this.machines.get(serial)?.bootsAt ?? Infinity) <= this.now,
      portFree: async () => true,
      simulatorOf: async (avd) => this.simulators.get(avd) ?? null,
      released: (serial) => this.released.push(serial),
      start: (avd, { serial }) => {
        const pid = ++this.pid;
        this.onStart?.();
        if (!this.broken.has(avd)) {
          this.machines.set(serial, { avd, pid, bootsAt: this.now + BOOT_MS });
        }
        return okAsync({ pid });
      },
      stop: (serial) => {
        this.machines.delete(serial);
        return okAsync('OK');
      },
      alive: (pid) => [...this.machines.values()].some((machine) => machine.pid === pid),
      kill: (pid) => {
        for (const [serial, machine] of this.machines) {
          if (machine.pid === pid) this.machines.delete(serial);
        }
      },
      outputTail: () => 'Segmentation fault',
      maxEmulators: async () => this.limit,
      thread: async (threadId) => {
        const activity = this.threads.get(threadId) ?? 'working';
        return activity === 'unknown' ? null : { title: `Title of ${threadId}`, activity };
      },
      wake: async (_userId, threadId, text) => {
        this.wakes.push({ threadId, text });
        return !this.wakeFails;
      },
      changed: () => {},
      gestureHelper: {
        installed: async (serial) => this.helpers.has(serial),
        remove: async (serial) => {
          if (this.machines.has(serial)) this.helpers.delete(serial);
          return this.machines.has(serial);
        },
        install: async (serial) => {
          await this.installing;
          if (this.acceptsHelper) this.helpers.add(serial);
        },
        answer: (id) => this.helperAnswers.get(id) ?? null,
        setAnswer: (id, answer) => this.helperAnswers.set(id, answer),
      },
      onWaited: (ms) => this.waits.push(ms),
      onLine: (length) => this.lineLengths.push(length),
      onEnded: (reason) => this.ended.push(reason),
      onPhoneRequest: (outcome) => this.phoneOutcomes.push(outcome),
    };
  }

  leases() {
    return createDeviceLeases(this.deps());
  }

  /** An emulator the user started from the Device panel, already booted. */
  userEmulator(serial: string, avd: string): void {
    this.machines.set(serial, { avd, pid: null, bootsAt: 0 });
  }

  phone(serial: string, hardwareId?: string): void {
    this.machines.set(serial, { avd: '', pid: null, bootsAt: 0, hardwareId });
  }

  connected(): ConnectedDevice[] {
    return [...this.machines].map(([serial, { hardwareId }]) => ({
      serial,
      state: 'device',
      isEmulator: isEmulator(serial),
      ...(hardwareId && { hardwareId }),
    }));
  }

  /** Let everything that needs no time happen. */
  async settle(): Promise<void> {
    for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve));
  }

  async advance(ms: number): Promise<void> {
    const until = this.now + ms;
    await this.settle();
    while (true) {
      const next = Math.min(...this.sleepers.map(({ at }) => at));
      if (next > until) break;
      this.now = next;
      const due = this.sleepers.filter(({ at }) => at <= next);
      this.sleepers = this.sleepers.filter(({ at }) => at > next);
      for (const { wake } of due) wake();
      await this.settle();
    }
    this.now = until;
  }
}
