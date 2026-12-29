import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

// oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- third-party type from @bufbuild/protobuf
import { create, type MessageInitShape as MessageInit } from '@bufbuild/protobuf';
import {
  BROWSER_V1_CARRIER_EVENTS,
  BROWSER_V1_SCHEMA_FINGERPRINT,
  decodeBrowserCarrier,
  encodeBrowserCarrier,
} from '@funny/shared/browser-protocol';
import { DeliveryClass, Representation, StatusCode } from '@funny/shared/browser-v1/common';
import { InteractiveEnvelopeSchema } from '@funny/shared/browser-v1/interactive';
import { CarrierEnvelopeSchema } from '@funny/shared/browser-v1/transport';
import { FailureCode } from '@funny/shared/runner-v2/common';

import { log } from '../../lib/logger.js';
import { TunnelDispatchError } from '../../services/grpc/tunnel-handler.js';
import { RunnerRequestTimeoutError } from '../../services/runner-ports.js';
import {
  BrowserV1AtMostOnceInputStore,
  setupBrowserV1Interactive,
} from '../../services/socketio/browser-v1-interactive.js';
import { bodyText } from '../helpers/builders-services.js';
import { fakeRunnerAccess } from '../helpers/runner-access-fakes.js';
import { FakeRunnerRequestPort, FakeRunnerTerminalPort } from '../helpers/runner-port-fakes.js';
import { createMockSocket } from '../helpers/socketio-test-mocks.js';

function wire(
  deliveryClass: DeliveryClass,
  payload: MessageInit<typeof InteractiveEnvelopeSchema>['payload'],
) {
  return encodeBrowserCarrier(
    create(CarrierEnvelopeSchema, {
      generatedSchemaFingerprint: BROWSER_V1_SCHEMA_FINGERPRINT,
      payload: {
        case: 'interactive',
        value: create(InteractiveEnvelopeSchema, {
          delivery: { deliveryClass },
          payload,
        }),
      },
    }),
  );
}

function fixture(projectOwner = 'user-1', inputOrdinals = new BrowserV1AtMostOnceInputStore()) {
  const terminals = new FakeRunnerTerminalPort();
  const requests = new FakeRunnerRequestPort();
  terminals.available.add('runner-1');
  requests.available.add('runner-1');
  const socket = createMockSocket({
    data: {
      browserV1: {
        principalUserId: 'user-1',
        assignments: {
          terminal: Representation.BROWSER_V1,
          browserSession: Representation.BROWSER_V1,
        },
      },
    },
  });
  setupBrowserV1Interactive(socket, 'user-1', {
    terminals,
    requests,
    runnerAccess: fakeRunnerAccess({
      runnerFor: () => 'runner-1',
      owners: { 'runner-1': 'user-1' },
    }),
    getProjectOwnerId: async () => projectOwner,
    inputOrdinals,
  });
  return { socket, terminals, requests };
}

describe('browser.v1 terminal interactive carrier', () => {
  test('maps the typed terminal lifecycle through the runner terminal port', async () => {
    const { socket, terminals } = fixture();
    const messages = [
      [
        DeliveryClass.SNAPSHOT_RECOVERABLE,
        {
          case: 'terminal' as const,
          value: {
            terminalId: 'pty-1',
            payload: {
              case: 'spawn' as const,
              value: {
                terminalId: 'pty-1',
                cwd: '/workspace',
                columns: 100,
                rows: 30,
                projectId: 'project-1',
              },
            },
          },
        },
      ],
      [
        DeliveryClass.AT_MOST_ONCE,
        {
          case: 'terminal' as const,
          value: {
            terminalId: 'pty-1',
            payload: {
              case: 'write' as const,
              value: { inputOrdinal: 1n, data: new TextEncoder().encode('echo hi\n') },
            },
          },
        },
      ],
      [
        DeliveryClass.COALESCIBLE,
        {
          case: 'terminal' as const,
          value: {
            terminalId: 'pty-1',
            payload: { case: 'resize' as const, value: { columns: 120, rows: 40 } },
          },
        },
      ],
      [
        DeliveryClass.AT_MOST_ONCE,
        {
          case: 'terminal' as const,
          value: {
            terminalId: 'pty-1',
            payload: { case: 'signal' as const, value: { signal: 'SIGINT' } },
          },
        },
      ],
      [
        DeliveryClass.COALESCIBLE,
        {
          case: 'terminal' as const,
          value: {
            terminalId: 'pty-1',
            payload: { case: 'rename' as const, value: { title: 'Tests' } },
          },
        },
      ],
      [
        DeliveryClass.SNAPSHOT_RECOVERABLE,
        {
          case: 'terminal' as const,
          value: {
            terminalId: 'pty-1',
            payload: { case: 'reconnect' as const, value: { lastSeenOutputSequence: 4n } },
          },
        },
      ],
      [
        DeliveryClass.SNAPSHOT_RECOVERABLE,
        {
          case: 'terminal' as const,
          value: {
            terminalId: 'pty-1',
            payload: { case: 'restore' as const, value: {} },
          },
        },
      ],
      [
        DeliveryClass.DURABLE,
        {
          case: 'terminal' as const,
          value: {
            terminalId: 'pty-1',
            payload: { case: 'close' as const, value: { reason: 'done' } },
          },
        },
      ],
    ] as const;

    for (const [deliveryClass, payload] of messages) {
      await socket.trigger(BROWSER_V1_CARRIER_EVENTS.interactive, wire(deliveryClass, payload));
    }

    expect(terminals.events.map(({ event }) => event.type)).toEqual([
      'pty:spawn',
      'pty:write',
      'pty:resize',
      'pty:signal',
      'pty:rename',
      'pty:reconnect',
      'pty:restore',
      'pty:close',
    ]);
    expect(terminals.events[1]?.event.data.data).toBe('echo hi\n');
  });

  test('does not replay a duplicate input ordinal and rejects cross-user projects safely', async () => {
    const ordinals = new BrowserV1AtMostOnceInputStore();
    const allowed = fixture('user-1', ordinals);
    const input = wire(DeliveryClass.AT_MOST_ONCE, {
      case: 'terminal',
      value: {
        terminalId: 'pty-1',
        payload: {
          case: 'write',
          value: { inputOrdinal: 1n, data: new TextEncoder().encode('x') },
        },
      },
    });
    await allowed.socket.trigger(BROWSER_V1_CARRIER_EVENTS.interactive, input);
    await allowed.socket.trigger(BROWSER_V1_CARRIER_EVENTS.interactive, input);
    expect(allowed.terminals.events).toHaveLength(1);
    const reconnected = fixture('user-1', ordinals);
    await reconnected.socket.trigger(BROWSER_V1_CARRIER_EVENTS.interactive, input);
    expect(reconnected.terminals.events).toHaveLength(0);

    const denied = fixture('user-2');
    await denied.socket.trigger(
      BROWSER_V1_CARRIER_EVENTS.interactive,
      wire(DeliveryClass.SNAPSHOT_RECOVERABLE, {
        case: 'terminal',
        value: {
          terminalId: 'pty-2',
          payload: {
            case: 'spawn',
            value: { terminalId: 'pty-2', cwd: '/private', projectId: 'project-2' },
          },
        },
      }),
    );
    expect(denied.terminals.events).toHaveLength(0);
    const response = denied.socket.emitted.find(
      ({ event }) => event === BROWSER_V1_CARRIER_EVENTS.interactive,
    );
    expect(decodeBrowserCarrier(response?.data as Uint8Array | undefined)).toMatchObject({
      ok: true,
      envelope: {
        payload: {
          case: 'interactive',
          value: {
            payload: {
              case: 'terminal',
              value: {
                payload: {
                  case: 'error',
                  value: { status: { code: StatusCode.NOT_FOUND } },
                },
              },
            },
          },
        },
      },
    });
  });

  test('maps browser-session lifecycle and suppresses duplicate at-most-once input', async () => {
    const previousSecret = process.env.RUNNER_AUTH_SECRET;
    process.env.RUNNER_AUTH_SECRET = 'browser-v1-test-secret';
    try {
      const { socket, requests } = fixture();
      const messages = [
        wire(DeliveryClass.SNAPSHOT_RECOVERABLE, {
          case: 'browserSession',
          value: {
            browserSessionId: 'browser-1',
            payload: {
              case: 'open',
              value: { targetUrl: 'https://example.test', projectId: 'project-1' },
            },
          },
        }),
        wire(DeliveryClass.COALESCIBLE, {
          case: 'browserSession',
          value: {
            browserSessionId: 'browser-1',
            payload: { case: 'navigate', value: { targetUrl: 'https://example.test/docs' } },
          },
        }),
        wire(DeliveryClass.AT_MOST_ONCE, {
          case: 'browserSession',
          value: {
            browserSessionId: 'browser-1',
            payload: {
              case: 'input',
              value: { inputOrdinal: 1n, action: { type: 'click', x: 10, y: 20 } },
            },
          },
        }),
        wire(DeliveryClass.AT_MOST_ONCE, {
          case: 'browserSession',
          value: {
            browserSessionId: 'browser-1',
            payload: {
              case: 'input',
              value: { inputOrdinal: 1n, action: { type: 'click', x: 10, y: 20 } },
            },
          },
        }),
        wire(DeliveryClass.VOLATILE, {
          case: 'browserSession',
          value: {
            browserSessionId: 'browser-1',
            payload: { case: 'heartbeat', value: { ordinal: 1n } },
          },
        }),
        wire(DeliveryClass.SNAPSHOT_RECOVERABLE, {
          case: 'browserSession',
          value: {
            browserSessionId: 'browser-1',
            payload: { case: 'close', value: { reason: 'user', closeId: 'c-1' } },
          },
        }),
      ];
      for (const message of messages) {
        await socket.trigger(BROWSER_V1_CARRIER_EVENTS.interactive, message);
      }

      expect(requests.requests).toHaveLength(5);
      expect(
        requests.requests.map(({ request }) => JSON.parse(bodyText(request.body)).type),
      ).toEqual([
        'browser-session:open',
        'browser-session:navigate',
        'browser-session:input',
        'browser-session:heartbeat',
        'browser-session:close',
      ]);
      // The close's id travels to the runner, which echoes it in `closed`.
      expect(JSON.parse(bodyText(requests.requests[4]!.request.body)).data).toMatchObject({
        sessionId: 'browser-1',
        reason: 'user',
        closeId: 'c-1',
      });
      expect(JSON.parse(bodyText(requests.requests[2]!.request.body)).data).toMatchObject({
        sessionId: 'browser-1',
        type: 'click',
        x: 10,
        y: 20,
      });
    } finally {
      if (previousSecret === undefined) delete process.env.RUNNER_AUTH_SECRET;
      else process.env.RUNNER_AUTH_SECRET = previousSecret;
    }
  });

  test('reports UNAVAILABLE to the browser panel instead of rejecting when runner send fails', async () => {
    const previousSecret = process.env.RUNNER_AUTH_SECRET;
    process.env.RUNNER_AUTH_SECRET = 'browser-v1-test-secret';
    try {
      const { socket, requests } = fixture();
      requests.request = async () => {
        throw new Error('Runner request timed out');
      };

      await socket.trigger(
        BROWSER_V1_CARRIER_EVENTS.interactive,
        wire(DeliveryClass.SNAPSHOT_RECOVERABLE, {
          case: 'browserSession',
          value: {
            browserSessionId: 'browser-timeout',
            payload: {
              case: 'open',
              value: { targetUrl: 'https://example.test', projectId: 'project-1' },
            },
          },
        }),
      );

      const response = socket.emitted.find(
        ({ event }) => event === BROWSER_V1_CARRIER_EVENTS.interactive,
      );
      expect(decodeBrowserCarrier(response?.data as Uint8Array | undefined)).toMatchObject({
        ok: true,
        envelope: {
          payload: {
            case: 'interactive',
            value: {
              payload: {
                case: 'browserSession',
                value: {
                  browserSessionId: 'browser-timeout',
                  payload: {
                    case: 'status',
                    value: {
                      code: StatusCode.UNAVAILABLE,
                      message: 'Browser session runner is unavailable',
                    },
                  },
                },
              },
            },
          },
        },
      });
    } finally {
      if (previousSecret === undefined) delete process.env.RUNNER_AUTH_SECRET;
      else process.env.RUNNER_AUTH_SECRET = previousSecret;
    }
  });
});

describe('browser.v1 browser-session command that fails on its way to the runner', () => {
  const previousSecret = process.env.RUNNER_AUTH_SECRET;
  let warn: ReturnType<typeof spyOn<typeof log, 'warn'>>;
  let error: ReturnType<typeof spyOn<typeof log, 'error'>>;

  beforeEach(() => {
    process.env.RUNNER_AUTH_SECRET = 'browser-v1-test-secret';
    warn = spyOn(log, 'warn').mockImplementation(() => log);
    error = spyOn(log, 'error').mockImplementation(() => log);
  });

  afterEach(() => {
    warn.mockRestore();
    error.mockRestore();
    if (previousSecret === undefined) delete process.env.RUNNER_AUTH_SECRET;
    else process.env.RUNNER_AUTH_SECRET = previousSecret;
  });

  const navigate = () =>
    wire(DeliveryClass.COALESCIBLE, {
      case: 'browserSession',
      value: {
        browserSessionId: 'browser-1',
        payload: { case: 'navigate', value: { targetUrl: 'https://private.test/?token=abc' } },
      },
    });

  function expectOneUnavailableStatus(socket: ReturnType<typeof createMockSocket>) {
    expect(socket.emitted.map(({ event }) => event)).toEqual([
      BROWSER_V1_CARRIER_EVENTS.interactive,
    ]);
    // SAFETY: the handler emits the carrier's encoded bytes on this event.
    expect(decodeBrowserCarrier(socket.emitted[0]?.data as Uint8Array)).toMatchObject({
      ok: true,
      envelope: {
        payload: {
          case: 'interactive',
          value: {
            payload: {
              case: 'browserSession',
              value: {
                browserSessionId: 'browser-1',
                payload: {
                  case: 'status',
                  value: {
                    code: StatusCode.UNAVAILABLE,
                    message: 'Browser session runner is unavailable',
                  },
                },
              },
            },
          },
        },
      },
    });
  }

  test.each([
    ['RunnerRequestTimeoutError', new RunnerRequestTimeoutError('runner-1', 30_000)],
    [
      'TunnelDispatchError',
      new TunnelDispatchError('runner tunnel stream is unavailable', FailureCode.UNAVAILABLE, true),
    ],
  ])('answers UNAVAILABLE once and does not retry on a %s', async (_name, failure) => {
    const { socket, requests } = fixture();
    let attempts = 0;
    requests.request = async () => {
      attempts++;
      throw failure;
    };

    await expect(
      socket.trigger(BROWSER_V1_CARRIER_EVENTS.interactive, navigate()),
    ).resolves.toBeUndefined();

    expect(attempts).toBe(1);
    expectOneUnavailableStatus(socket);
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    // The exact fields: the command's payload (here its URL) is not among them.
    const logged: unknown[] = warn.mock.calls[0] ?? [];
    expect(logged[1]).toEqual({
      namespace: 'socketio',
      event: 'browser-session:navigate',
      userId: 'user-1',
      runnerId: 'runner-1',
      error: failure.message,
    });
  });

  test('answers the same status when no runner is available', async () => {
    const { socket, requests } = fixture();
    requests.available.clear();

    await socket.trigger(BROWSER_V1_CARRIER_EVENTS.interactive, navigate());

    expect(requests.requests).toHaveLength(0);
    expectOneUnavailableStatus(socket);
  });
});
