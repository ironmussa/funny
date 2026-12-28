/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 * @domain depends: device-lease-book, device-lease-emulators, phone-identity, phone-request-state
 *
 * The threads that asked their owner for a phone (openspec
 * `device-connect-phone`, D8). A phone that is free is given at once; otherwise
 * the request waits, and the first phone nobody holds goes to the thread that
 * asked first, however it was connected. Each request wakes its thread at most
 * once: it is settled in the book before the thread is told.
 */

import { randomUUID } from 'crypto';

import { isIosPhone } from '@funny/shared/ios-device';
import type { PhoneRequestView } from '@funny/shared/phone-connect';
import { err, ok, type Result } from 'neverthrow';

import type { ConnectedDevice, DeviceToolError } from './device-adb.js';
import {
  isEmulator,
  leaseError,
  type Book,
  type DeviceLeaseDeps,
  type LeaseOwner,
} from './device-lease-book.js';
import type { LeaseEmulators } from './device-lease-emulators.js';
import type { DeviceLease, PhoneRequest } from './device-lease-store.js';
import { isSameDevice, onePerPhone } from './phone-identity.js';
import { nextPhoneRequestState, type PhoneRequestEvent } from './phone-request-state.js';

/** How long the owner has to connect one. */
export const PHONE_REQUEST_MS = 30 * 60_000;
/** Settled requests kept for their cards. */
const MAX_SETTLED = 50;

type AskOutcome =
  | { kind: 'ready'; serial: string }
  /** `asked`: this call made the request; otherwise it already waited. */
  | { kind: 'pending'; id: string; asked: boolean };
export type PhoneAnswer = AskOutcome & { notice?: string };

export function createPhoneRequests(deps: DeviceLeaseDeps, book: Book, emulators: LeaseEmulators) {
  const pending = () => book.phoneRequests.filter(({ state }) => state === 'pending');
  const pendingOf = (threadId: string) => pending().find((r) => r.threadId === threadId);

  function apply(
    request: PhoneRequest,
    event: PhoneRequestEvent,
    phone?: Pick<ConnectedDevice, 'serial' | 'model'>,
  ): boolean {
    const next = nextPhoneRequestState(request.state, event);
    if (!next) return false;
    request.state = next;
    request.settledAt = deps.now();
    request.serial = phone?.serial ?? null;
    request.model = phone?.model ?? null;
    const settled = book.phoneRequests.filter(({ state }) => state !== 'pending');
    for (const old of settled.slice(0, -MAX_SETTLED)) {
      book.phoneRequests.splice(book.phoneRequests.indexOf(old), 1);
    }
    book.commit(request.userId);
    deps.onPhoneRequest(next);
    return true;
  }

  /** Android phones: a request is for one, and an iPhone is asked for by name (`takeIphone`). */
  const isAndroidPhone = (serial: string) => !isEmulator(serial) && !isIosPhone(serial);
  const freePhones = (online: ConnectedDevice[]) =>
    onePerPhone(online).filter(({ serial }) => isAndroidPhone(serial) && !book.leaseOn(serial));

  function give(who: LeaseOwner, { serial }: ConnectedDevice): DeviceLease {
    return book.reserve(who, { serial, avd: null, origin: 'user', state: 'ready', wake: false });
  }

  /** The phone the thread already has; one that is gone is given up. */
  function heldPhone(
    threadId: string,
    online: ConnectedDevice[],
    ofKind: (serial: string) => boolean = isAndroidPhone,
  ): ConnectedDevice | undefined {
    for (const lease of book.holds(threadId).filter(({ serial }) => ofKind(serial))) {
      const device = online.find((d) => isSameDevice(d, lease));
      if (device) {
        lease.activeAt = deps.now();
        return online.find(({ serial }) => serial === lease.serial) ?? device;
      }
      emulators.finish(lease, 'exited');
    }
    return undefined;
  }

  /** Give the thread a phone now, or record that it waits for one. Runs inside `exclusive`. */
  async function askNow(
    who: LeaseOwner,
    reason: string | undefined,
  ): Promise<Result<AskOutcome, DeviceToolError>> {
    const listed = await book.devices();
    return listed.map((devices): AskOutcome => {
      const online = devices.filter(({ state }) => state === 'device');
      const waiting = pendingOf(who.threadId);
      const held = heldPhone(who.threadId, online);
      const phone = held ?? freePhones(online).at(0);
      if (phone) {
        if (!held) give(who, phone);
        if (waiting) apply(waiting, 'connect', phone);
        return { kind: 'ready', serial: phone.serial };
      }
      if (waiting) return { kind: 'pending', id: waiting.id, asked: false };
      const id = randomUUID();
      book.phoneRequests.push({
        id,
        threadId: who.threadId,
        userId: who.userId,
        reason: reason?.trim() || null,
        state: 'pending',
        createdAt: deps.now(),
        settledAt: null,
        serial: null,
        model: null,
      });
      book.commit(who.userId);
      return { kind: 'pending', id, asked: true };
    });
  }

  function ask(
    who: LeaseOwner,
    reason: string | undefined,
  ): Promise<Result<PhoneAnswer, DeviceToolError>> {
    return book.exclusive(async () => {
      const notice = book.takeNotice(who.threadId);
      const answer = await askNow(who, reason);
      return answer.map((outcome) => (notice ? { ...outcome, notice } : outcome));
    });
  }

  /**
   * A connected iPhone for the thread, now or never: Xcode pairs one, not funny,
   * so there is no card for its owner to answer.
   */
  function takeIphone(who: LeaseOwner): Promise<Result<string, DeviceToolError>> {
    return book.exclusive(async () => {
      const listed = await book.devices();
      return listed.andThen((devices) => {
        const online = devices.filter(({ state }) => state === 'device');
        const held = heldPhone(who.threadId, online, isIosPhone);
        if (held) return ok(held.serial);
        const iphones = online.filter(({ serial }) => isIosPhone(serial));
        const free = iphones.find(({ serial }) => !book.leaseOn(serial));
        if (free) return ok(give(who, free).serial);
        return iphones.length > 0
          ? err(leaseError('device-in-use', 'Another thread is using the connected iPhone.'))
          : err(leaseError('no-device', NO_IPHONE_TEXT));
      });
    });
  }

  type Told = { request: PhoneRequest; text: string; lease?: DeviceLease };

  function expireLate(): Told[] {
    const late = pending().filter((r) => deps.now() - r.createdAt >= PHONE_REQUEST_MS);
    return late.flatMap((request) =>
      apply(request, 'expire') ? [{ request, text: EXPIRED_TEXT }] : [],
    );
  }

  /** Whether the request may get a phone now. That of a thread that is gone ends here. */
  async function mayGet(request: PhoneRequest): Promise<boolean> {
    const thread = await deps.thread(request.threadId);
    if (thread?.activity === 'gone') apply(request, 'cancel');
    // Declined or withdrawn while its thread was asked about; or nothing is known of the thread.
    return thread !== null && request.state === 'pending';
  }

  /** Give the free phones, oldest request first. Runs inside `exclusive`. */
  async function giveFree(): Promise<Told[]> {
    if (pending().length === 0) return [];
    const listed = (await book.devices()).unwrapOr([]);
    const free = freePhones(listed.filter(({ state }) => state === 'device'));
    const told: Told[] = [];
    for (const request of pending()) {
      if (free.length === 0) break;
      if (!(await mayGet(request))) continue;
      const [phone] = free.splice(0, 1);
      const lease = give(request, phone);
      apply(request, 'connect', phone);
      told.push({ request, lease, text: connectedText(phone.serial) });
    }
    return told;
  }

  /** Give the phones nobody holds to the threads that wait, oldest first, and end the late requests. */
  async function settle(): Promise<void> {
    if (pending().length === 0) return;
    // The threads are told after the book's step, which must not wait for an agent.
    const told = await book.exclusive(async () => [...expireLate(), ...(await giveFree())]);
    for (const { request, text, lease } of told) {
      const delivered = await deps.wake(request.userId, request.threadId, text);
      if (!delivered && lease) void emulators.end(lease, 'wake-failed');
    }
  }

  const viewOf = (request: PhoneRequest): PhoneRequestView => ({
    id: request.id,
    threadId: request.threadId,
    reason: request.reason,
    state: request.state,
    expiresAt: request.createdAt + PHONE_REQUEST_MS,
    serial: request.serial,
    model: request.model,
  });

  /** Another user's request is not found, like one that does not exist. */
  const ownedBy = (userId: string, id: string) =>
    book.phoneRequests.find((request) => request.id === id && request.userId === userId);

  return {
    ask,
    takeIphone,
    settle,
    waiting: () => pending().length > 0,

    /** Drop the requests of threads that are gone. */
    async dropGone(): Promise<void> {
      for (const request of pending()) {
        const thread = await deps.thread(request.threadId);
        if (thread?.activity === 'gone') apply(request, 'cancel');
      }
    },

    /** The thread took a phone by using it: it waits for none, and needs no word of it. */
    took(threadId: string, serial: string): void {
      const waiting = pendingOf(threadId);
      if (waiting && isAndroidPhone(serial)) apply(waiting, 'connect', { serial });
    },

    /** The thread no longer asks. False when it did not. */
    withdraw(threadId: string): boolean {
      const waiting = pendingOf(threadId);
      return waiting ? apply(waiting, 'cancel') : false;
    },

    view(userId: string, id: string): PhoneRequestView | null {
      const request = ownedBy(userId, id);
      return request ? viewOf(request) : null;
    },

    /** The owner says no. One that was settled meanwhile is answered as it is. */
    decline(userId: string, id: string): PhoneRequestView | null {
      const request = ownedBy(userId, id);
      if (!request) return null;
      if (apply(request, 'decline')) {
        void deps.wake(request.userId, request.threadId, DECLINED_TEXT);
      }
      return viewOf(request);
    },
  };
}

const NO_IPHONE_TEXT =
  'No iPhone is connected, or the runner is not a Mac with Xcode. Ask the user to connect one with a ' +
  'cable to the computer of the runner, accept "Trust this computer" on it, and turn on Settings > ' +
  'Privacy & Security > Developer Mode; then try again. An iOS simulator (device_start) needs none of this.';

/** What an agent must know of the phone it was given. */
export function phoneReadyText(serial: string): string {
  const shell = isIosPhone(serial)
    ? `xcrun devicectl … --device ${serial}`
    : `adb -s '${serial}' …`;
  return (
    `The phone ${serial} is reserved for this thread. It is the user's own phone: only touch what ` +
    `your task needs. In a shell always name it: ${shell}. Call device_stop when you ` +
    'are done with it.'
  );
}

const connectedText = (serial: string) => `The user connected a phone. ${phoneReadyText(serial)}`;

const DECLINED_TEXT =
  'The user declined to connect a phone. Do not ask for one again unless they tell you to; go on ' +
  'without it, for example on an emulator, or say what is left to test.';

const EXPIRED_TEXT =
  'Nobody connected a phone within 30 minutes, so your request for one expired. Go on without it, ' +
  'for example on an emulator, or say what is left to test on a phone.';
