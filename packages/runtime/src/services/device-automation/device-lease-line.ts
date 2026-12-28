/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 * @domain depends: device-lease-book, device-lease-emulators
 *
 * Who gets an emulator, and when (openspec `device-emulator-queue`, D4 and D5):
 * the thread asking when a place is free, else the threads in line in order of
 * arrival. An emulator the user left running is lent before another is started.
 */

import { ok, type Result } from 'neverthrow';

import type { ConnectedDevice, DeviceToolError } from './device-adb.js';
import {
  isEmulator,
  type Book,
  type DeviceLeaseDeps,
  type StartRequest,
} from './device-lease-book.js';
import type { Boot, LeaseEmulators } from './device-lease-emulators.js';
import type { DeviceLease } from './device-lease-store.js';

const FIRST_PORT = 5554;
const LAST_PORT = 5584;

type StartOutcome =
  | { kind: 'ready'; serial: string; avd: string | null; reused: boolean }
  | { kind: 'booting'; serial: string }
  | { kind: 'queued'; position: number; holders: string[] };

/** `notice`: why the emulator the thread had before is gone, when it was not told yet. */
export type StartAnswer = StartOutcome & { notice?: string };

export function createLeaseLine(deps: DeviceLeaseDeps, book: Book, emulators: LeaseEmulators) {
  async function freePort(devices: ConnectedDevice[]): Promise<number | null> {
    for (let port = FIRST_PORT; port <= LAST_PORT; port += 2) {
      const serial = `emulator-${port}`;
      if (book.leaseOn(serial) || devices.some((device) => device.serial === serial)) continue;
      if ((await deps.portFree(port)) && (await deps.portFree(port + 1))) return port;
    }
    return null;
  }

  /** Emulators online or on their way, whoever started them. */
  function runningEmulators(devices: ConnectedDevice[]): number {
    const serials = [...devices, ...book.leases].map(({ serial }) => serial);
    return new Set(serials.filter(isEmulator)).size;
  }

  /** The emulator of `avd` the user started, held by a thread or not. */
  async function userEmulator(
    devices: ConnectedDevice[],
    avd: string,
  ): Promise<ConnectedDevice | null> {
    for (const device of devices) {
      if (!device.isEmulator || book.leaseOn(device.serial)?.origin === 'agent') continue;
      if ((await deps.avdOf(device.serial)) === avd) return device;
    }
    return null;
  }

  /**
   * The serial a new emulator for `request` gets, or null when it must wait. An
   * AVD runs in several clean copies; a simulator is one, so a thread that wants
   * it waits for whoever has it.
   */
  async function newSerial(
    request: StartRequest,
    simulator: string | null,
    listed: ConnectedDevice[],
  ): Promise<string | null> {
    if (runningEmulators(listed) >= (await deps.maxEmulators(request.userId))) return null;
    if (simulator) return book.leaseOn(simulator) ? null : simulator;
    const port = await freePort(listed);
    return port === null ? null : `emulator-${port}`;
  }

  /** Give `request` an emulator now, or null when it must wait. Runs inside `exclusive`. */
  async function place(
    request: StartRequest,
    mayStart: boolean,
    wake: boolean,
  ): Promise<{ lease: DeviceLease; reused: boolean } | null> {
    const listed = await book.devices();
    // What runs is not known: starting one more could pass the limit.
    if (listed.isErr()) return null;
    const simulator = await deps.simulatorOf(request.avd);
    const users = await userEmulator(listed.value, request.avd);
    if (users) {
      // It holds its AVD for itself: a clean instance beside it exits as it starts.
      if (users.state !== 'device' || book.leaseOn(users.serial)) return null;
      const lease = book.reserve(request, {
        serial: users.serial,
        avd: request.avd,
        origin: 'user',
        state: 'starting',
        wake,
      });
      return { lease, reused: true };
    }
    if (!mayStart) return null;
    const serial = await newSerial(request, simulator, listed.value);
    if (serial === null) return null;
    const lease = book.reserve(request, {
      serial,
      avd: request.avd,
      origin: 'agent',
      state: 'starting',
      wake,
    });
    return { lease, reused: false };
  }

  /** Give the free places to the threads in line, in order. */
  function serve(): Promise<void> {
    return book.exclusive(async () => {
      let mayStart = true;
      for (const waiter of [...book.waiters]) {
        const placed = await place(waiter, mayStart, true);
        // Only the first may start one; those behind it can still use one the user left on.
        if (!placed) {
          mayStart = false;
          continue;
        }
        book.leaveLine(waiter.threadId);
        deps.onWaited(deps.now() - waiter.since);
        void emulators.boot(placed.lease, placed.reused ? null : { headless: waiter.headless });
      }
    });
  }

  async function holderNames(): Promise<string[]> {
    const names: string[] = [];
    for (const lease of book.leases.filter(({ serial }) => isEmulator(serial))) {
      names.push(`${lease.serial}: thread "${await book.titleOf(lease.threadId)}"`);
    }
    return names;
  }

  async function queued(threadId: string): Promise<StartOutcome> {
    const position = book.waiters.findIndex((waiter) => waiter.threadId === threadId) + 1;
    return { kind: 'queued', position, holders: await holderNames() };
  }

  type Claim =
    | { lease: DeviceLease; reused: boolean; boot?: Boot }
    | { queued: Promise<StartOutcome> };

  /** The emulator the thread already has, unless it exited since. */
  async function heldEmulator(threadId: string): Promise<DeviceLease | null> {
    const held = book.emulatorOf(threadId);
    if (!held || held.state === 'starting') return held ?? null;
    const listed = await book.devices();
    const online = listed.isErr() || listed.value.some(({ serial }) => serial === held.serial);
    if (online || (held.pid !== null && deps.alive(held.pid, held.avd ?? ''))) return held;
    book.notices[threadId] = book.exitText(held);
    emulators.finish(held, 'exited');
    return null;
  }

  function claimStart(request: StartRequest): Promise<Claim> {
    return book.exclusive(async (): Promise<Claim> => {
      const held = await heldEmulator(request.threadId);
      if (held) return { lease: held, reused: true, boot: emulators.bootOf(held.serial) };
      const inLine = book.waiters.find((waiter) => waiter.threadId === request.threadId);
      const placed = inLine ? null : await place(request, book.waiters.length === 0, false);
      if (placed) {
        const launch = placed.reused ? null : { headless: request.headless };
        return { ...placed, boot: emulators.boot(placed.lease, launch) };
      }
      const { threadId, userId, avd, headless } = request;
      if (inLine) Object.assign(inLine, { avd, headless });
      else book.waiters.push({ threadId, userId, avd, headless, since: deps.now() });
      book.commit(userId);
      return { queued: queued(request.threadId) };
    });
  }

  async function startFor(
    request: StartRequest,
    waitMs: number,
  ): Promise<Result<StartOutcome, DeviceToolError>> {
    const claim = await claimStart(request);
    if ('queued' in claim) return ok(await claim.queued);
    const { lease, reused } = claim;
    const answer: StartOutcome = { kind: 'ready', serial: lease.serial, avd: lease.avd, reused };
    if (!claim.boot) return ok(answer);
    const outcome = await Promise.race([claim.boot, deps.sleep(waitMs).then(() => null)]);
    if (!outcome) {
      if (lease.state === 'ready') return ok(answer);
      // The call answers now; the thread is woken when the emulator is up.
      lease.wake = true;
      book.commit(lease.userId);
      return ok({ kind: 'booting', serial: lease.serial });
    }
    return outcome.map(() => answer);
  }

  /** `startFor`, with what the thread was not told about its previous emulator. */
  async function startWithNotice(
    request: StartRequest,
    waitMs: number,
  ): Promise<Result<StartAnswer, DeviceToolError>> {
    const before = book.takeNotice(request.threadId);
    const answer = await startFor(request, waitMs);
    // An emulator found dead by this very call leaves its notice here.
    const notice = before ?? book.takeNotice(request.threadId);
    return answer.map((outcome) => (notice ? { ...outcome, notice } : outcome));
  }

  return { serve, start: startWithNotice, runningEmulators };
}
