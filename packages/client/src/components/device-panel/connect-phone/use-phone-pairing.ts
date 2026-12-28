import type {
  PhonePairing,
  PhonePairingOverview,
  PhonePairingStart,
} from '@funny/shared/phone-connect';
import { useCallback, useEffect, useRef, useState } from 'react';

import { deviceApi } from '@/lib/api/device';
import { setVisibleInterval } from '@/lib/visible-interval';

const POLL_MS = 1_000;

export interface PhonePairingSession {
  /** Null before one is started. */
  pairing: PhonePairing | null;
  qr: string | null;
  /** Why the last start was refused. */
  startError: string | null;
  start: (body: PhonePairingStart) => void;
  /** Ends the pairing in progress and forgets it. */
  cancel: () => void;
}

interface FollowedPairing {
  overview: PhonePairingOverview | null;
  session: PhonePairingSession;
}

interface Current {
  pairing: PhonePairing | null;
  qr: string | null;
  startError: string | null;
}

const NONE: Current = { pairing: null, qr: null, startError: null };

export const isPairingActive = (pairing: PhonePairing | null) =>
  pairing !== null && ['waiting', 'pairing', 'connecting'].includes(pairing.state);

/** The previous value when the answer says the same, so a poll that finds nothing new renders nothing. */
export function keepSame<T>(prev: T | null, next: T): T {
  return prev !== null && JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
}

/**
 * The dialog's pairing on the runner: started, followed while the dialog is
 * open and cancelled with it. `overview` also says which phones show a code.
 */
export function usePhonePairing(polling: boolean, threadId?: string): FollowedPairing {
  const [overview, setOverview] = useState<PhonePairingOverview | null>(null);
  const [current, setCurrent] = useState<Current>(NONE);
  /** The pairing on the runner that is this dialog's, null when it has none. */
  const ownId = useRef<string | null>(null);
  /** Counts starts and cancels: an answer that arrives after another one is not used. */
  const turn = useRef(0);

  const drop = useCallback(() => {
    turn.current++;
    const id = ownId.current;
    ownId.current = null;
    // One that has ended answers the same; there is nothing to tell the user.
    if (id) void deviceApi.cancelPairing(id, threadId);
  }, [threadId]);

  const cancel = useCallback(() => {
    drop();
    setCurrent(NONE);
  }, [drop]);

  const start = useCallback(
    (body: PhonePairingStart) => {
      drop();
      const mine = turn.current;
      setCurrent(NONE);
      void deviceApi.startPairing(body, threadId).then((res) => {
        const late = turn.current !== mine;
        if (res.isErr()) {
          if (!late) setCurrent({ ...NONE, startError: res.error.message });
          return;
        }
        const { pairing, qr } = res.value;
        // Closed or restarted while it was asked for: nobody would use it.
        if (late) return void deviceApi.cancelPairing(pairing.id, threadId);
        ownId.current = pairing.id;
        setCurrent({ pairing, qr: qr ?? null, startError: null });
      });
    },
    [drop, threadId],
  );

  useEffect(() => drop, [drop]);

  useEffect(() => {
    if (!polling) return;
    const controller = new AbortController();
    let inFlight = false;
    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      const asked = ownId.current;
      const res = await deviceApi.pairing(controller.signal, threadId);
      inFlight = false;
      if (controller.signal.aborted || res.isErr()) return;
      const answer = res.value;
      // One failed check does not hide discovery, which would drop a code being scanned.
      setOverview((prev) =>
        keepSame(prev, {
          ...answer,
          discovery: answer.discovery || (prev?.discovery ?? false),
        }),
      );
      if (!asked || asked !== ownId.current) return;
      setCurrent((prev) => {
        if (!prev.pairing) return prev;
        if (answer.pairing?.id === asked) {
          const pairing = keepSame(prev.pairing, answer.pairing);
          return pairing === prev.pairing ? prev : { ...prev, pairing };
        }
        // The runner restarted, or another dialog took its place.
        return isPairingActive(prev.pairing)
          ? { ...prev, pairing: { ...prev.pairing, state: 'cancelled' } }
          : prev;
      });
    };
    void poll();
    const stop = setVisibleInterval(() => void poll(), POLL_MS);
    return () => {
      controller.abort();
      stop();
    };
  }, [polling, threadId]);

  return { overview, session: { ...current, start, cancel } };
}
