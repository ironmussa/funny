import { describe, expect, test } from 'bun:test';

import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import {
  BrowserSessionController,
  BrowserSessionMessageSchema,
  BrowserSessionAgentActionKind,
  BrowserSessionPointerKind,
  type BrowserSessionMessage,
} from '@funny/shared/browser-v1/interactive';

import { browserSessionEventFromV1 } from './browser-session-v1-events';

/** Encode and decode, so the test sees what actually crosses the wire. */
function wire(payload: BrowserSessionMessage['payload']): BrowserSessionMessage {
  const message = create(BrowserSessionMessageSchema, { browserSessionId: 's1', payload });
  return fromBinary(BrowserSessionMessageSchema, toBinary(BrowserSessionMessageSchema, message));
}

describe('browserSessionEventFromV1', () => {
  test.each([
    [
      'ready with viewport and controller',
      {
        case: 'ready',
        value: {
          targetUrl: 'https://a.test/',
          viewport: { width: 800, height: 600 },
          controller: BrowserSessionController.USER,
        },
      },
      {
        type: 'browser-session:ready',
        data: {
          sessionId: 's1',
          url: 'https://a.test/',
          viewport: { width: 800, height: 600 },
          controller: 'user',
          audioMuted: false,
          host: undefined,
          desktopInstanceId: undefined,
          targetId: undefined,
        },
      },
    ],
    [
      'ready with embedded desktop host metadata',
      {
        case: 'ready',
        value: {
          targetUrl: 'https://embedded.test/',
          controller: BrowserSessionController.AGENT,
          host: 'embedded',
          desktopInstanceId: 'inst-42',
          targetId: 'target-7',
        },
      },
      {
        type: 'browser-session:ready',
        data: {
          sessionId: 's1',
          url: 'https://embedded.test/',
          viewport: undefined,
          controller: 'agent',
          audioMuted: false,
          host: 'embedded',
          desktopInstanceId: 'inst-42',
          targetId: 'target-7',
        },
      },
    ],
    [
      'audio',
      { case: 'audio', value: { muted: false } },
      { type: 'browser-session:audio', data: { sessionId: 's1', muted: false } },
    ],
    [
      'a completed download',
      {
        case: 'download',
        value: {
          id: 'g1',
          name: 'r.csv',
          bytes: 12n,
          outcome: 'completed',
          startedAtMs: 5n,
          endedAtMs: 9n,
        },
      },
      {
        type: 'browser-session:download',
        data: {
          sessionId: 's1',
          id: 'g1',
          name: 'r.csv',
          bytes: 12,
          outcome: 'completed',
          reason: undefined,
          startedAt: 5,
          endedAt: 9,
        },
      },
    ],
    [
      'a download with an unknown outcome reads as failed',
      {
        case: 'download',
        value: { id: 'g2', name: 'x', bytes: 0n, outcome: 'weird', startedAtMs: 1n },
      },
      {
        type: 'browser-session:download',
        data: {
          sessionId: 's1',
          id: 'g2',
          name: 'x',
          bytes: 0,
          outcome: 'failed',
          reason: undefined,
          startedAt: 1,
          endedAt: undefined,
        },
      },
    ],
    [
      'viewport',
      { case: 'viewport', value: { width: 1280, height: 720 } },
      { type: 'browser-session:viewport', data: { sessionId: 's1', width: 1280, height: 720 } },
    ],
    [
      'navigated',
      { case: 'navigated', value: { url: 'https://b.test/' } },
      { type: 'browser-session:navigated', data: { sessionId: 's1', url: 'https://b.test/' } },
    ],
    [
      'controller',
      { case: 'controller', value: { controller: BrowserSessionController.AGENT } },
      { type: 'browser-session:controller', data: { sessionId: 's1', controller: 'agent' } },
    ],
    [
      "controller with the agent's take-over request",
      {
        case: 'controller',
        value: { controller: BrowserSessionController.AGENT, takeoverRequest: 'Log in' },
      },
      {
        type: 'browser-session:controller',
        data: { sessionId: 's1', controller: 'agent', takeoverRequest: 'Log in' },
      },
    ],
    [
      'pending dialog',
      {
        case: 'dialog',
        value: { dialog: { type: 'prompt', message: 'Name?', defaultValue: 'x' } },
      },
      {
        type: 'browser-session:dialog',
        data: { sessionId: 's1', dialog: { type: 'prompt', message: 'Name?', defaultValue: 'x' } },
      },
    ],
    [
      'answered dialog',
      { case: 'dialog', value: {} },
      { type: 'browser-session:dialog', data: { sessionId: 's1', dialog: null } },
    ],
    [
      'agent opened',
      { case: 'agentOpened', value: { threadId: 't1', url: 'https://c.test/' } },
      {
        type: 'browser-session:agent-opened',
        data: { sessionId: 's1', threadId: 't1', url: 'https://c.test/' },
      },
    ],
    [
      'pointer',
      { case: 'pointer', value: { x: 10, y: 20, kind: BrowserSessionPointerKind.CLICK } },
      { type: 'browser-session:pointer', data: { sessionId: 's1', x: 10, y: 20, kind: 'click' } },
    ],
    [
      'agent action with a point and a detail',
      {
        case: 'agentAction',
        value: { kind: BrowserSessionAgentActionKind.PRESS, x: 4, y: 5, detail: 'Enter' },
      },
      {
        type: 'browser-session:agent-action',
        data: { sessionId: 's1', kind: 'press', x: 4, y: 5, detail: 'Enter' },
      },
    ],
    [
      'agent action on the whole page',
      { case: 'agentAction', value: { kind: BrowserSessionAgentActionKind.SCREENSHOT } },
      { type: 'browser-session:agent-action', data: { sessionId: 's1', kind: 'screenshot' } },
    ],
    [
      'close',
      { case: 'close', value: { reason: 'idle' } },
      { type: 'browser-session:closed', data: { sessionId: 's1', reason: 'idle' } },
    ],
    [
      'close answering a client close',
      { case: 'close', value: { reason: 'user', closeId: 'c-1' } },
      { type: 'browser-session:closed', data: { sessionId: 's1', reason: 'user', closeId: 'c-1' } },
    ],
    [
      'close with the error that caused it',
      { case: 'close', value: { reason: 'error', message: 'No Chromium binary found' } },
      {
        type: 'browser-session:closed',
        data: { sessionId: 's1', reason: 'error', message: 'No Chromium binary found' },
      },
    ],
  ] as const)('%s', (_name, payload, expected) => {
    expect(browserSessionEventFromV1(wire(payload as BrowserSessionMessage['payload']))).toEqual(
      expected,
    );
  });

  test('a pointer without a kind is ignored', () => {
    expect(
      browserSessionEventFromV1(wire({ case: 'pointer', value: { x: 1, y: 2 } } as never)),
    ).toBeNull();
  });

  test('client → server requests are not panel events', () => {
    expect(
      browserSessionEventFromV1(wire({ case: 'navigate', value: { targetUrl: 'x' } } as never)),
    ).toBeNull();
  });
});
