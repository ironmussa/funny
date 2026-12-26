import { afterEach, describe, expect, it, vi } from 'bun:test';

import { DeliveryClass } from '@funny/shared/browser-v1/common';

import {
  installBrowserSessionTransport,
  sendBrowserSessionRealtime,
} from './browser-session-realtime';

let release: (() => void) | undefined;
afterEach(() => release?.());

describe('browser session realtime transport', () => {
  it('rejects commands before connection, while disconnected, and after teardown', () => {
    const sendInteractive = vi.fn();
    let connected = false;
    expect(sendBrowserSessionRealtime('session', { case: 'heartbeat' })).toBe(false);
    release = installBrowserSessionTransport({ connected: () => connected, sendInteractive });
    expect(sendBrowserSessionRealtime('session', { case: 'heartbeat' })).toBe(false);
    expect(sendInteractive).not.toHaveBeenCalled();
    connected = true;
    expect(sendBrowserSessionRealtime('session', { case: 'heartbeat' })).toBe(true);
    release();
    expect(sendBrowserSessionRealtime('session', { case: 'heartbeat' })).toBe(false);
    expect(sendInteractive).toHaveBeenCalledTimes(1);
  });

  it('preserves per-session input ordinals when the connection is replaced', () => {
    const first = vi.fn();
    const second = vi.fn();
    release = installBrowserSessionTransport({ connected: () => true, sendInteractive: first });
    sendBrowserSessionRealtime('input-a', { case: 'input', action: { kind: 'click' } });
    release();
    release = installBrowserSessionTransport({ connected: () => true, sendInteractive: second });
    sendBrowserSessionRealtime('input-a', { case: 'input', action: { kind: 'click' } });
    sendBrowserSessionRealtime('input-b', { case: 'input', action: { kind: 'click' } });
    const ordinalOf = (call: any): bigint => call[0].payload.value.payload.value.inputOrdinal;
    const a1 = ordinalOf(first.mock.calls[0]);
    // A replaced connection keeps counting up for the same session.
    expect(ordinalOf(second.mock.calls[0])).toBeGreaterThan(a1);
    // Another session has its own counter, which starts from the clock, not 1.
    expect(ordinalOf(second.mock.calls[1])).toBeGreaterThan(1n);
    expect(second.mock.calls[0][0].delivery.deliveryClass).toBe(DeliveryClass.AT_MOST_ONCE);
  });

  it('keeps request metadata and negotiated delivery classes for commands', () => {
    const sendInteractive = vi.fn();
    release = installBrowserSessionTransport({ connected: () => true, sendInteractive });
    sendBrowserSessionRealtime('inspect', {
      case: 'inspect',
      requestId: 'request-1',
      selector: { kind: 'at', x: 5, y: 8 },
    });
    expect(sendInteractive).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ requestId: 'request-1' }),
        delivery: expect.objectContaining({ deliveryClass: DeliveryClass.SNAPSHOT_RECOVERABLE }),
        payload: expect.objectContaining({
          case: 'browserSession',
          value: expect.objectContaining({
            browserSessionId: 'inspect',
            payload: expect.objectContaining({
              case: 'inspect',
              value: expect.objectContaining({ selector: { kind: 'at', x: 5, y: 8 } }),
            }),
          }),
        }),
      }),
    );
  });
});
