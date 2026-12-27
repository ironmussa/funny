import { describe, expect, test } from 'bun:test';

import { create } from '@bufbuild/protobuf';
import { BROWSER_V1_CARRIER_EVENTS, decodeBrowserCarrier } from '@funny/shared/browser-protocol';
import {
  DeliveryClass,
  Representation,
  ScopeKind,
  StatusCode,
} from '@funny/shared/browser-v1/common';
import { ApplicationEventSchema } from '@funny/shared/browser-v1/events';
import { InteractiveEnvelopeSchema } from '@funny/shared/browser-v1/interactive';

import {
  SocketIoBrowserEventSink,
  type BrowserSinkTelemetry,
} from '../../services/socketio/browser-event-sink.js';
import { serverWithNamespace } from '../helpers/builders-services.js';

function typedEvent() {
  return create(ApplicationEventSchema, {
    metadata: {
      eventId: 'event-1',
      scope: { kind: ScopeKind.USER, id: 'user-1' },
      sequence: 1n,
      revision: 1n,
    },
    delivery: { deliveryClass: DeliveryClass.SNAPSHOT_RECOVERABLE },
    payload: { case: 'user', value: { eventType: 'profile:updated' } },
  });
}

function socket(id: string) {
  const emitted: Array<{ event: string; payload: unknown }> = [];
  return {
    id,
    data: {},
    emitted,
    emit(event: string, payload: unknown) {
      emitted.push({ event, payload });
    },
  };
}

describe('rollout-aware browser event sink', () => {
  test('dispatches exactly one selected representation per client', () => {
    const legacy = socket('legacy');
    const binary = socket('binary');
    const shadow = socket('shadow');
    const sockets = new Map([
      [legacy.id, legacy],
      [binary.id, binary],
      [shadow.id, shadow],
    ]);
    const browser = {
      sockets,
      adapter: { rooms: new Map([['user:user-1', new Set(sockets.keys())]]) },
    };
    const telemetry: BrowserSinkTelemetry[] = [];
    const sink = new SocketIoBrowserEventSink(serverWithNamespace(browser), {
      selectRepresentation: (candidate) =>
        // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
        candidate.id === 'binary'
          ? Representation.BROWSER_V1
          : candidate.id === 'shadow'
            ? Representation.SHADOW
            : Representation.LEGACY,
      telemetry: (event) => telemetry.push(event),
    });

    sink.publish({
      scope: { kind: 'user', userId: 'user-1' },
      logicalType: 'profile:updated',
      trafficClass: 'events',
      delivery: { class: 'snapshot-recoverable' },
      legacyEvent: { type: 'profile:updated', nickname: 'Ada' },
      browserV1: typedEvent(),
    });

    expect(legacy.emitted.map(({ event }) => event)).toEqual(['profile:updated']);
    expect(binary.emitted.map(({ event }) => event)).toEqual([BROWSER_V1_CARRIER_EVENTS.event]);
    expect(shadow.emitted.map(({ event }) => event)).toEqual(['profile:updated']);
    expect(decodeBrowserCarrier(binary.emitted[0]?.payload as Uint8Array)).toMatchObject({
      ok: true,
      envelope: { payload: { case: 'event' } },
    });
    expect(telemetry).toContainEqual(
      expect.objectContaining({ representation: 'shadow', dispatched: false }),
    );
  });

  test('browser sessions are never sent as legacy events', () => {
    const legacy = socket('legacy');
    const shadow = socket('shadow');
    const binary = socket('binary');
    const sockets = new Map([
      [legacy.id, legacy],
      [shadow.id, shadow],
      [binary.id, binary],
    ]);
    const browser = {
      sockets,
      adapter: { rooms: new Map([['user:user-1', new Set(sockets.keys())]]) },
    };
    const sink = new SocketIoBrowserEventSink(serverWithNamespace(browser), {
      selectRepresentation: (candidate) =>
        // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
        candidate.id === 'binary'
          ? Representation.BROWSER_V1
          : candidate.id === 'shadow'
            ? Representation.SHADOW
            : Representation.LEGACY,
    });

    sink.publish({
      scope: { kind: 'user', userId: 'user-1' },
      logicalType: 'browser-session:pointer',
      trafficClass: 'browserSession',
      delivery: { class: 'volatile' },
      legacyEvent: { type: 'browser-session:pointer', data: { sessionId: 's1' } },
      browserV1Interactive: create(InteractiveEnvelopeSchema, {
        delivery: { deliveryClass: DeliveryClass.VOLATILE },
        payload: {
          case: 'browserSession',
          value: { browserSessionId: 's1', payload: { case: 'pointer', value: { x: 1, y: 2 } } },
        },
      }),
    });

    expect(legacy.emitted).toEqual([]);
    expect(shadow.emitted).toEqual([]);
    expect(binary.emitted.map(({ event }) => event)).toEqual([
      BROWSER_V1_CARRIER_EVENTS.interactive,
    ]);
  });

  test('evicts revoked sharees and sends typed outcomes to binary subscribers', () => {
    const binary = socket('binary');
    binary.data = { browserV1: { assignments: { events: Representation.BROWSER_V1 } } };
    const sockets = new Map([[binary.id, binary]]);
    const socketsLeave: string[][] = [];
    const browser = {
      sockets,
      adapter: { rooms: new Map([['user:user-1', new Set(sockets.keys())]]) },
      in: () => ({ socketsLeave: (rooms: string[]) => socketsLeave.push(rooms) }),
    };
    const sink = new SocketIoBrowserEventSink(serverWithNamespace(browser));

    sink.evictFromThread('user-1', 'thread-1');

    expect(socketsLeave).toEqual([['thread:thread-1:stream', 'thread:thread-1:presence']]);
    expect(binary.emitted.map(({ event }) => event)).toEqual([
      BROWSER_V1_CARRIER_EVENTS.event,
      BROWSER_V1_CARRIER_EVENTS.event,
    ]);
    const outcomes = binary.emitted.map(({ payload }) =>
      decodeBrowserCarrier(payload as Uint8Array),
    );
    expect(outcomes).toMatchObject([
      {
        ok: true,
        envelope: {
          payload: {
            case: 'event',
            value: {
              payload: {
                case: 'subscriptionOutcome',
                value: {
                  scope: { kind: ScopeKind.THREAD_STREAM },
                  outcome: {
                    case: 'status',
                    value: { code: StatusCode.REVOKED },
                  },
                },
              },
            },
          },
        },
      },
      {
        ok: true,
        envelope: {
          payload: {
            case: 'event',
            value: {
              payload: {
                case: 'subscriptionOutcome',
                value: {
                  scope: { kind: ScopeKind.THREAD_PRESENCE },
                  outcome: {
                    case: 'status',
                    value: { code: StatusCode.REVOKED },
                  },
                },
              },
            },
          },
        },
      },
    ]);
  });

  test('bounds a slow binary consumer and reports resource exhaustion', () => {
    const slow = {
      ...socket('slow'),
      data: { browserV1: { assignments: { events: Representation.BROWSER_V1 } } },
      conn: { transport: { writable: false, once: () => {} } },
      once: () => {},
    };
    const sockets = new Map([[slow.id, slow]]);
    const browser = {
      sockets,
      adapter: { rooms: new Map([['user:user-1', new Set(sockets.keys())]]) },
    };
    const telemetry: BrowserSinkTelemetry[] = [];
    const sink = new SocketIoBrowserEventSink(serverWithNamespace(browser), {
      telemetry: (event) => telemetry.push(event),
    });
    const publication = {
      scope: { kind: 'user' as const, userId: 'user-1' },
      logicalType: 'profile:updated',
      trafficClass: 'events' as const,
      delivery: { class: 'durable' as const },
      legacyEvent: { type: 'profile:updated' },
      browserV1: typedEvent(),
    };

    for (let index = 0; index < 262; index += 1) sink.publish(publication);

    expect(
      slow.emitted.filter(({ event }) => event === BROWSER_V1_CARRIER_EVENTS.event),
    ).toHaveLength(4);
    expect(slow.emitted.some(({ event }) => event === BROWSER_V1_CARRIER_EVENTS.control)).toBe(
      true,
    );
    expect(telemetry.some(({ reason }) => reason === 'exhausted')).toBe(true);
  });

  test('coalesces browserSession frames immediately while a slow socket waits for drain', async () => {
    const drainListeners: Array<() => void> = [];
    const slow = {
      ...socket('slow-frames'),
      data: { browserV1: { assignments: { browserSession: Representation.BROWSER_V1 } } },
      conn: {
        transport: {
          writable: false,
          once: (event: string, listener: () => void) => {
            if (event === 'drain') drainListeners.push(listener);
          },
        },
      },
      once: () => {},
    };
    const sockets = new Map([[slow.id, slow]]);
    const browser = {
      sockets,
      adapter: { rooms: new Map([['user:user-1', new Set(sockets.keys())]]) },
    };
    const sink = new SocketIoBrowserEventSink(serverWithNamespace(browser));
    const publishFrame = (seq: bigint) =>
      sink.publish({
        scope: { kind: 'user', userId: 'user-1' },
        logicalType: 'browser-session:frame',
        trafficClass: 'browserSession',
        delivery: { class: 'coalescible', coalescingKey: 'browser-frame:s1' },
        legacyEvent: { type: 'browser-session:frame' },
        browserV1Interactive: create(InteractiveEnvelopeSchema, {
          delivery: {
            deliveryClass: DeliveryClass.COALESCIBLE,
            coalescingKey: 'browser-frame:s1',
          },
          payload: {
            case: 'browserSession',
            value: {
              browserSessionId: 's1',
              payload: {
                case: 'frame',
                value: { sequence: seq, data: new Uint8Array([Number(seq)]) },
              },
            },
          },
        }),
      });

    publishFrame(1n);
    publishFrame(2n);
    publishFrame(3n);

    // Only frame 1 is sent immediately; frame 3 replaced frame 2 in the queue.
    expect(slow.emitted).toHaveLength(1);
    drainListeners.shift()?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(slow.emitted).toHaveLength(2);
    const decoded = slow.emitted.map(({ payload }) => decodeBrowserCarrier(payload as Uint8Array));
    const sequences = decoded.map((item) =>
      item.ok &&
      item.envelope.payload.case === 'interactive' &&
      item.envelope.payload.value.payload.case === 'browserSession' &&
      item.envelope.payload.value.payload.value.payload.case === 'frame'
        ? item.envelope.payload.value.payload.value.payload.value.sequence
        : null,
    );
    expect(sequences).toEqual([1n, 3n]);
  });
});
