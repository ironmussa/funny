import { beforeEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';

import { BrowserSessionFrameCodec } from '@funny/shared/browser-v1/interactive';

import {
  broadcast,
  getConnectedBrowserUserIds,
  getRelayStats,
  relayToUser,
  setBrowserEventSink,
  setIO,
} from '../../services/browser-events.js';
import { createEventsHandler } from '../../services/grpc/events-handler.js';
import { browserV1ResourceStore } from '../../services/socketio/browser-v1-resource-store.js';
import { serverWithNamespace } from '../helpers/builders-services.js';
import { FakeBrowserEventSink } from '../helpers/runner-port-fakes.js';

describe('browser-events Socket.IO delivery', () => {
  const calls: Array<{ room: string; event: string }> = [];

  beforeEach(() => {
    calls.length = 0;
    const browser = {
      sockets: { size: 2 },
      adapter: {
        rooms: new Map([
          ['user:alice', new Set()],
          ['user:bob', new Set()],
        ]),
      },
      emit: (event: string) => calls.push({ room: '*', event }),
      to: (room: string) => ({ emit: (event: string) => calls.push({ room, event }) }),
    };
    setIO(serverWithNamespace(browser));
  });

  test('continues delivering browser room events', () => {
    relayToUser('alice', { type: 'agent:status' });
    broadcast({ type: 'system:pulse' });
    expect(calls).toEqual([
      { room: 'user:alice', event: 'agent:status' },
      { room: '*', event: 'system:pulse' },
    ]);
    expect(getConnectedBrowserUserIds().sort()).toEqual(['alice', 'bob']);
  });

  test('reports browser connection counts without owning runner presence', () => {
    expect(getRelayStats()).toEqual({ browserClients: 2, browserUsers: 2 });
  });

  test('publishes terminal output as one typed interactive or legacy representation', () => {
    const sink = new FakeBrowserEventSink();
    setBrowserEventSink(sink);
    relayToUser('alice', {
      type: 'pty:data',
      threadId: '',
      data: { ptyId: 'pty-1', data: 'hello', sequence: 2n },
    });

    expect(sink.publications).toHaveLength(1);
    expect(sink.publications[0]).toMatchObject({
      scope: { kind: 'user', userId: 'alice' },
      trafficClass: 'terminal',
      browserV1Interactive: {
        payload: {
          case: 'terminal',
          value: {
            terminalId: 'pty-1',
            payload: { case: 'output', value: { sequence: 2n } },
          },
        },
      },
    });
  });

  test('serializes terminal output for legacy sockets without losing uint64 precision', () => {
    const wire: string[] = [];
    const socket = {
      data: {},
      emit: (type: string, event: unknown) => wire.push(JSON.stringify({ type, event })),
    };
    setIO(
      serverWithNamespace({
        sockets: new Map([['socket-1', socket]]),
        adapter: { rooms: new Map([['user:alice', new Set(['socket-1'])]]) },
      }),
    );

    const event = {
      type: 'pty:data',
      threadId: '',
      data: { ptyId: 'pty-1', data: '$ ', sequence: 9007199254740993n },
    };
    expect(() => relayToUser('alice', event)).not.toThrow();
    expect(wire).toEqual([
      JSON.stringify({
        type: 'pty:data',
        event: { ...event, data: { ...event.data, sequence: '9007199254740993' } },
      }),
    ]);

    const sink = new FakeBrowserEventSink();
    setBrowserEventSink(sink);
    relayToUser('alice', event);
    expect(sink.publications[0]?.browserV1Interactive).toMatchObject({
      payload: {
        case: 'terminal',
        value: { payload: { case: 'output', value: { sequence: 9007199254740993n } } },
      },
    });
    expect(event.data.sequence).toBe(9007199254740993n);
  });

  test('a closed event keeps the id of the client close it answers', () => {
    const sink = new FakeBrowserEventSink();
    setBrowserEventSink(sink);
    relayToUser('alice', {
      type: 'browser-session:closed',
      threadId: '',
      data: { sessionId: 'browser-1', reason: 'user', closeId: 'c-1' },
    });

    expect(sink.publications[0]?.browserV1Interactive).toMatchObject({
      payload: {
        case: 'browserSession',
        value: { payload: { case: 'close', value: { reason: 'user', closeId: 'c-1' } } },
      },
    });
  });

  test('a closed event carries the error that closed it', () => {
    const sink = new FakeBrowserEventSink();
    setBrowserEventSink(sink);
    relayToUser('alice', {
      type: 'browser-session:closed',
      threadId: '',
      data: { sessionId: 'browser-1', reason: 'error', message: 'No Chromium binary found' },
    });

    expect(sink.publications[0]?.browserV1Interactive).toMatchObject({
      payload: {
        case: 'browserSession',
        value: {
          payload: {
            case: 'close',
            value: { reason: 'error', message: 'No Chromium binary found' },
          },
        },
      },
    });
  });

  test('delivers normal browser frames inline as binary JPEG without touching the resource store', () => {
    const sink = new FakeBrowserEventSink();
    setBrowserEventSink(sink);
    const beforeUsage = browserV1ResourceStore.usage('alice').count;
    relayToUser('alice', {
      type: 'browser-session:frame',
      threadId: '',
      data: { sessionId: 'browser-1', data: Buffer.from('jpeg').toString('base64') },
    });

    const publication = sink.publications[0];
    expect(publication).toMatchObject({
      trafficClass: 'browserSession',
      delivery: { class: 'coalescible', coalescingKey: 'browser-frame:browser-1' },
      browserV1Interactive: {
        payload: {
          case: 'browserSession',
          value: {
            payload: {
              case: 'frame',
              value: {
                sequence: 1n,
                codec: BrowserSessionFrameCodec.JPEG,
                keyframe: true,
              },
            },
          },
        },
      },
    });
    const interactive = publication?.browserV1Interactive;
    const framePayload =
      interactive?.payload.case === 'browserSession' &&
      interactive.payload.value.payload.case === 'frame'
        ? interactive.payload.value.payload.value
        : undefined;
    expect(framePayload?.frame).toBeUndefined();
    expect(Buffer.from(framePayload?.data ?? []).toString()).toBe('jpeg');
    expect(browserV1ResourceStore.usage('alice').count).toBe(beforeUsage);
  });

  test('falls back to principal-scoped HTTP references for oversized browser frames', () => {
    const sink = new FakeBrowserEventSink();
    setBrowserEventSink(sink);
    const oversized = Buffer.alloc(1_600_000, 0x42);
    relayToUser('alice', {
      type: 'browser-session:frame',
      threadId: '',
      data: { sessionId: 'browser-big', data: oversized.toString('base64') },
    });

    const interactive = sink.publications[0]?.browserV1Interactive;
    const framePayload =
      interactive?.payload.case === 'browserSession' &&
      interactive.payload.value.payload.case === 'frame'
        ? interactive.payload.value.payload.value
        : undefined;
    const resourceId = framePayload?.frame?.resource?.id ?? '';
    expect(framePayload?.data?.byteLength ?? 0).toBe(0);
    expect(browserV1ResourceStore.get(resourceId, 'alice')?.bytes.byteLength).toBe(1_600_000);
    expect(browserV1ResourceStore.get(resourceId, 'bob')).toBeUndefined();
  });

  test('a closed browser session forgets its frame sequence', () => {
    const sink = new FakeBrowserEventSink();
    setBrowserEventSink(sink);
    const frame = () =>
      relayToUser('alice', {
        type: 'browser-session:frame',
        threadId: '',
        data: { sessionId: 'browser-closing', data: Buffer.from('jpeg').toString('base64') },
      });
    const sequenceOf = (index: number) => {
      const interactive = sink.publications[index]?.browserV1Interactive;
      return interactive?.payload.case === 'browserSession' &&
        interactive.payload.value.payload.case === 'frame'
        ? interactive.payload.value.payload.value.sequence
        : undefined;
    };

    frame();
    frame();
    expect(sequenceOf(1)).toBe(2n);
    relayToUser('alice', {
      type: 'browser-session:closed',
      threadId: '',
      data: { sessionId: 'browser-closing', reason: 'closed' },
    });
    frame();

    expect(sequenceOf(3)).toBe(1n);
  });

  test.each([
    [
      'ready',
      { url: 'https://a.test/', viewport: { width: 800, height: 600 }, controller: 'user' },
      'ready',
      'snapshot-recoverable',
      undefined,
      {
        targetUrl: 'https://a.test/',
        viewport: { width: 800, height: 600 },
        controller: 2,
        audioMuted: true,
      },
    ],
    [
      'viewport',
      { width: 1280, height: 720 },
      'viewport',
      'coalescible',
      'browser-viewport:s1',
      { width: 1280, height: 720 },
    ],
    [
      'navigated',
      { url: 'https://b.test/' },
      'navigated',
      'coalescible',
      'browser-navigated:s1',
      { url: 'https://b.test/' },
    ],
    [
      'controller',
      { controller: 'agent' },
      'controller',
      'coalescible',
      'browser-controller:s1',
      { controller: 1 },
    ],
    [
      'controller',
      { controller: 'agent', takeoverRequest: 'Log in to GitHub' },
      'controller',
      'coalescible',
      'browser-controller:s1',
      { controller: 1, takeoverRequest: 'Log in to GitHub' },
    ],
    [
      'dialog',
      { dialog: { type: 'confirm', message: 'Delete?' } },
      'dialog',
      'snapshot-recoverable',
      undefined,
      { dialog: { type: 'confirm', message: 'Delete?' } },
    ],
    [
      'agent-opened',
      { threadId: 't1', url: 'https://c.test/' },
      'agentOpened',
      'snapshot-recoverable',
      undefined,
      { threadId: 't1', url: 'https://c.test/' },
    ],
    ['audio', { muted: false }, 'audio', 'coalescible', 'browser-audio:s1', { muted: false }],
    [
      'download',
      { id: 'g1', name: 'r.csv', bytes: 12, outcome: 'completed', startedAt: 5, endedAt: 9 },
      'download',
      'snapshot-recoverable',
      undefined,
      { id: 'g1', name: 'r.csv', bytes: 12n, outcome: 'completed', startedAtMs: 5n, endedAtMs: 9n },
    ],
    [
      'pointer',
      { x: 10.4, y: 20.6, kind: 'click' },
      'pointer',
      'volatile',
      undefined,
      { x: 10, y: 21, kind: 2 },
    ],
  ] as const)(
    'browser-session:%s is published as browser.v1 %s',
    (type, data, payloadCase, deliveryClass, coalescingKey, value) => {
      const sink = new FakeBrowserEventSink();
      setBrowserEventSink(sink);
      relayToUser('alice', {
        type: `browser-session:${type}`,
        threadId: '',
        data: { sessionId: 's1', ...data },
      });

      // One typed publication, no separate legacy toUser delivery.
      expect(sink.deliveries).toHaveLength(1);
      const publication = sink.publications[0];
      expect(publication).toMatchObject({
        trafficClass: 'browserSession',
        delivery: { class: deliveryClass, coalescingKey },
        browserV1Interactive: {
          payload: {
            case: 'browserSession',
            value: { browserSessionId: 's1', payload: { case: payloadCase, value } },
          },
        },
      });
    },
  );

  test('an unmapped browser-session event is dropped, not sent as a legacy event', () => {
    const sink = new FakeBrowserEventSink();
    setBrowserEventSink(sink);
    relayToUser('alice', {
      type: 'browser-session:unknown',
      threadId: '',
      data: { sessionId: 's1' },
    });
    expect(sink.publications).toEqual([]);
    expect(sink.deliveries).toEqual([]);
  });
});

describe('browser frame numbers', () => {
  /** Relays one frame of `user`'s session and answers its number (undefined when dropped). */
  function frame(sessionId: string, user = 'alice'): bigint | undefined {
    const sink = new FakeBrowserEventSink();
    setBrowserEventSink(sink);
    const data = { sessionId, data: Buffer.from('jpeg').toString('base64') };
    relayToUser(user, { type: 'browser-session:frame', threadId: '', data });
    const interactive = sink.publications[0]?.browserV1Interactive;
    return interactive?.payload.case === 'browserSession' &&
      interactive.payload.value.payload.case === 'frame'
      ? interactive.payload.value.payload.value.sequence
      : undefined;
  }

  test("a user keeps the counters of its latest sessions only, and never drops another user's", () => {
    expect(frame('mine', 'bob-frames')).toBe(1n);
    expect(frame('first')).toBe(1n);
    for (let n = 0; n < 200; n += 1) frame(`invented-${n}`);
    expect(frame('first')).toBe(1n);
    expect(frame('invented-199')).toBe(2n);
    expect(frame('mine', 'bob-frames')).toBe(2n);
  });

  test('a session id no session has is not relayed', () => {
    expect(frame('x'.repeat(10_000))).toBeUndefined();
  });

  test("the end of the runner's event stream drops its counters", () => {
    expect(frame('thread:t1', 'carol')).toBe(1n);
    expect(frame('thread:t1', 'carol')).toBe(2n);
    // SAFETY: the handler only listens to the call until a frame arrives.
    const call = new EventEmitter() as never;
    createEventsHandler({ isActive: () => true } as never)(call, {
      correlationId: 'c',
      method: 'events',
      principal: { runnerId: 'r1', userId: 'carol', tenantId: null },
    } as never);
    (call as EventEmitter).emit('close');
    expect(frame('thread:t1', 'carol')).toBe(1n);
  });
});
