import type { WSEvent } from '@funny/shared';
import type { DataOperationName } from '@funny/shared/runner-data-operations';
import { RunnerCapability } from '@funny/shared/runner-v2/common';

import { log } from '../lib/logger.js';
import { GrpcEventReplayStore } from './grpc-event-replay-store.js';
import { GrpcOperationOutbox } from './grpc-operation-outbox.js';
import { GrpcOperationsAdapter } from './grpc-operations-adapter.js';
import {
  RunnerGrpcClient,
  type RunnerGrpcClientOptions,
  type RunnerGrpcStreamName,
  type RunnerGrpcWireMessage,
} from './grpc-runner-client.js';
import { GrpcTerminalReplayStore } from './grpc-terminal-replay-store.js';
import {
  RunnerControlDispatcher,
  type RunnerControlCommandHandler as GrpcControlCommandHandler,
} from './runner-control-dispatcher.js';
import { RunnerEventPublisher } from './runner-event-publisher.js';
import { RunnerTerminalAdapter, type GrpcTerminalCommand } from './runner-terminal-adapter.js';
import { RunnerTunnelAdapter } from './runner-tunnel-adapter.js';
import type { ServerCallOptions } from './server-interfaces.js';

export type { GrpcTerminalCommand };

export type { GrpcControlCommandHandler };

/** How often closed, acknowledged executions are dropped from the event log. */
const SETTLED_SWEEP_MS = 10 * 60_000;

/** The runner's event log, without the executions earlier processes finished. */
function openEventReplayStore(): GrpcEventReplayStore {
  const store = new GrpcEventReplayStore();
  const dropped = store.dropSettledScopes();
  if (dropped > 0) {
    log.info('Dropped acknowledged event executions of earlier runner processes', {
      namespace: 'runner-grpc',
      dropped,
    });
  }
  return store;
}

/** Adapts the existing team-client API to one negotiated runner.v2 session. */
export class GrpcTeamTransport {
  readonly client: RunnerGrpcClient;
  private readonly operations: GrpcOperationsAdapter;
  private readonly events: RunnerEventPublisher;
  private readonly terminal: RunnerTerminalAdapter;
  private readonly tunnel: RunnerTunnelAdapter;
  private readonly control: RunnerControlDispatcher;
  private shutdownComplete = false;
  private readonly settledSweep: ReturnType<typeof setInterval>;

  constructor(
    options: RunnerGrpcClientOptions & {
      outbox?: GrpcOperationOutbox;
      events?: GrpcEventReplayStore;
      terminals?: GrpcTerminalReplayStore;
      handleTunnel?: (request: Request, signal: AbortSignal) => Promise<Response>;
      handleTerminal?: (command: GrpcTerminalCommand, respond: (event: WSEvent) => void) => void;
      handleControl?: GrpcControlCommandHandler;
      onControl?: (message: RunnerGrpcWireMessage) => void;
      onStreamMessage?: (name: RunnerGrpcStreamName, message: RunnerGrpcWireMessage) => void;
    },
  ) {
    this.events = new RunnerEventPublisher(
      { send: (_name, message) => this.client.send('events', message) },
      options.events ?? openEventReplayStore(),
    );
    const onActivated = options.onActivated;
    const onDisconnected = options.onDisconnected;
    this.operations = new GrpcOperationsAdapter(
      { send: (_name, message) => this.client.deliver('operations', message) },
      options.outbox ?? new GrpcOperationOutbox(),
    );
    this.control = new RunnerControlDispatcher(
      {
        sendControl: (message) => this.client.sendControl(message),
        isActive: () => this.client.isActive(),
      },
      options.handleControl,
    );
    this.tunnel = new RunnerTunnelAdapter(
      {
        send: (_name, message) => this.client.send('tunnel', message),
        waitForDrain: (name) => this.client.waitForDrain(name),
      },
      options.handleTunnel,
    );
    this.terminal = new RunnerTerminalAdapter(
      { send: (_name, message) => this.client.send('terminal', message) },
      options.terminals ?? new GrpcTerminalReplayStore(),
      options.handleTerminal,
    );
    this.client = new RunnerGrpcClient({
      ...options,
      eventCursors: this.events.resumeCursors(),
      onActivated: (hello) => {
        const negotiatedFrameBytes = Number(hello.effectiveLimits?.maxFrameBytes);
        if (Number.isSafeInteger(negotiatedFrameBytes) && negotiatedFrameBytes > 0) {
          this.tunnel.setMaxFrameBytes(negotiatedFrameBytes);
          this.terminal.setMaxFrameBytes(negotiatedFrameBytes);
        }
        this.operations.activated();
        this.events.setUserEventsEnabled(
          (hello.enabledCapabilities ?? []).includes(RunnerCapability.USER_EVENTS),
        );
        this.events.activated();
        onActivated?.(hello);
      },
      onDisconnected: (error) => {
        // Tunnel requests are bound to the session they arrived on: the server
        // dropped them with it, so stop the local work instead of streaming a
        // response nobody will read (or onto the next session).
        this.tunnel.shutdown('gRPC session disconnected');
        // A non-retryable disconnect (e.g. session replaced by a newer runner)
        // yields permanently: stop the periodic sweep timer so a replaced
        // transport never mutates the shared replay store.
        if (!this.client.willReconnect()) clearInterval(this.settledSweep);
        onDisconnected?.(error);
      },
      onControl: (message) => {
        this.control.receive(message);
        options.onControl?.(message);
      },
      onStreamMessage: (name, message) => {
        if (name === 'operations') this.operations.receive(message);
        else if (name === 'events') this.events.receiveReceipt(message);
        else if (name === 'tunnel') this.tunnel.receive(message);
        else if (name === 'terminal') this.terminal.receive(message);
        options.onStreamMessage?.(name, message);
      },
    });
    this.settledSweep = setInterval(() => this.sweepSettledExecutions(), SETTLED_SWEEP_MS);
    this.settledSweep.unref?.();
  }

  private sweepSettledExecutions(): void {
    if (!this.client.isActive()) return;
    try {
      const dropped = this.events.sweepSettledExecutions();
      if (dropped > 0) {
        log.debug('Dropped acknowledged event executions', { namespace: 'runner-grpc', dropped });
      }
    } catch (error) {
      log.warn('Sweeping acknowledged event executions failed', {
        namespace: 'runner-grpc',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  start(): void {
    this.client.start();
  }

  shutdown(reason?: string): void {
    if (this.shutdownComplete) return;
    this.shutdownComplete = true;
    clearInterval(this.settledSweep);
    this.client.shutdown(reason);
    this.operations.shutdown();
    this.tunnel.shutdown();
    this.terminal.shutdown();
    this.control.shutdown();
    this.events.shutdown();
  }

  request<Body extends object>(
    eventType: DataOperationName,
    input: Body,
    options?: ServerCallOptions,
  ): Promise<any> {
    return this.operations.request(eventType, input, options);
  }

  publish(event: WSEvent): void {
    if (event.type.startsWith('pty:')) {
      this.terminal.publish(event);
      return;
    }
    this.events.publish(event);
  }
}
