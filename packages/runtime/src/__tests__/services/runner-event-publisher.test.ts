import { describe, expect, test, vi } from 'bun:test';

import type { WSEvent } from '@funny/shared';
import { EventDurability } from '@funny/shared/runner-v2/events';

import { GrpcEventReplayStore } from '../../services/grpc-event-replay-store.js';
import type { RunnerGrpcWireMessage } from '../../services/grpc-runner-client.js';
import {
  RunnerEventPublisher,
  runnerEventDurability,
} from '../../services/runner-event-publisher.js';

describe('RunnerEventPublisher', () => {
  test('classifies terminal, durable, and transient events', () => {
    expect(runnerEventDurability({ type: 'agent:result', threadId: 't', data: {} })).toBe(
      EventDurability.TERMINAL,
    );
    expect(
      runnerEventDurability({ type: 'agent:status', threadId: 't', data: { status: 'running' } }),
    ).toBe(EventDurability.DURABLE);
    expect(runnerEventDurability({ type: 'thread:updated', threadId: 't', data: {} })).toBe(
      EventDurability.TRANSIENT,
    );
  });

  test('sends what the agent is producing now as transient, not durable', () => {
    expect(
      runnerEventDurability({
        type: 'agent:activity',
        threadId: 't',
        data: { phase: 'tool_input', toolName: 'Write', chars: 8_400 },
      }),
    ).toBe(EventDurability.TRANSIENT);
  });

  test('publishes stored events and acknowledges contiguous receipts', () => {
    const send = vi.fn(() => true);
    const store = new GrpcEventReplayStore(':memory:');
    vi.spyOn(store, 'append').mockImplementation((event) => ({
      ...event,
      sequence: 1n,
      occurredAt: '2026-08-31T00:00:00.000Z',
    }));
    const acknowledge = vi.spyOn(store, 'acknowledge').mockReturnValue(true);
    const publisher = new RunnerEventPublisher({ send }, store);

    publisher.publish({
      type: 'agent:status',
      threadId: 'thread-1',
      data: { status: 'running' },
    });
    expect(send).toHaveBeenCalledWith('events', expect.objectContaining({ sequence: '1' }));

    publisher.receiveReceipt({
      scope: { threadId: 'thread-1', executionId: 'execution-1' },
      accepted: { highestContiguousSequence: '1' },
    });
    expect(acknowledge).toHaveBeenCalledWith(
      { threadId: 'thread-1', executionId: 'execution-1' },
      1n,
    );
  });

  describe('an event the server refused as out of order', () => {
    /** A live execution that sent `count` events, and what is sent from then on. */
    function live(count: number) {
      const sent: RunnerGrpcWireMessage[] = [];
      const publisher = new RunnerEventPublisher(
        {
          send: (_name, message) => {
            sent.push(message);
            return true;
          },
        },
        new GrpcEventReplayStore(':memory:'),
      );
      for (let index = 1; index <= count; index += 1) {
        publisher.publish({ type: 'agent:tool_output', threadId: 't', data: {} } as WSEvent);
      }
      const scope = sent[0].scope;
      sent.length = 0;
      const refuse = (sequence: number, expected: number) =>
        publisher.receiveReceipt({
          scope,
          gap: { requestedSequence: String(sequence), earliestAvailableSequence: String(expected) },
        });
      return { publisher, scope, refuse, sequences: () => sent.map((message) => message.sequence) };
    }

    test('is sent again, with the ones after it, in order', () => {
      const { publisher, scope, refuse, sequences } = live(4);
      publisher.receiveReceipt({ scope, accepted: { highestContiguousSequence: '1' } });
      refuse(3, 2);
      expect(sequences()).toEqual(['2', '3', '4']);
    });

    test('is sent again once for all the refusals of one gap', () => {
      const { refuse, sequences } = live(4);
      refuse(2, 1);
      refuse(3, 1);
      refuse(4, 1);
      expect(sequences()).toEqual(['1', '2', '3', '4']);
    });

    test('a later gap of the same execution is sent again too', () => {
      const { refuse, sequences } = live(3);
      refuse(2, 1);
      refuse(3, 2);
      expect(sequences()).toEqual(['1', '2', '3', '2', '3']);
    });

    test('every page is sent again when more events wait than one page holds', () => {
      const { publisher, scope, refuse, sequences } = live(150);
      refuse(2, 1);
      expect(sequences()).toHaveLength(100);
      publisher.receiveReceipt({ scope, accepted: { highestContiguousSequence: '100' } });
      expect(sequences()).toHaveLength(150);
      expect(sequences().at(-1)).toBe('150');
    });

    test('the answer to a pruned history is not a refusal', () => {
      const { refuse, sequences } = live(2);
      refuse(1, 3);
      expect(sequences()).toEqual([]);
    });
  });

  describe('a backlog after a reconnect', () => {
    const PERMISSION_DENIED = 3;

    /** A store with one unacknowledged event in each of `count` executions. */
    function backlog(count: number) {
      const store = new GrpcEventReplayStore(':memory:');
      for (let index = 0; index < count; index += 1) {
        store.append({
          scope: {
            threadId: `thread-${index}`,
            executionId: `execution-${String(index).padStart(4, '0')}`,
          },
          eventType: 'git:status',
          data: {},
          durability: EventDurability.TRANSIENT,
          occurredAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
        });
      }
      return store;
    }

    function sentScopes(send: ReturnType<typeof vi.fn>) {
      return send.mock.calls.map(
        ([, message]) => message.scope as { threadId: string; executionId: string },
      );
    }

    test('drops the events the server refuses for good, and keeps a retryable failure', () => {
      const send = vi.fn(() => true);
      const store = backlog(2);
      const publisher = new RunnerEventPublisher({ send }, store);
      publisher.activated();
      const [deleted, retried] = sentScopes(send);

      publisher.receiveReceipt({
        scope: deleted,
        failure: {
          code: PERMISSION_DENIED,
          message: 'event scope is not authorized',
          retryable: false,
        },
      });
      publisher.receiveReceipt({
        scope: retried,
        failure: { code: 9, message: 'runner session is not active', retryable: true },
      });

      expect(store.pendingScopes().map((scope) => scope.executionId)).toEqual([
        retried.executionId,
      ]);
    });

    test('a gap for pruned history can be encoded for the wire', () => {
      const messages: RunnerGrpcWireMessage[] = [];
      const send = (_name: 'events', message: RunnerGrpcWireMessage) => {
        messages.push(message);
        return true;
      };
      // The scope keeps one event, so the second one prunes the first.
      const store = new GrpcEventReplayStore(':memory:', { maxEventsPerScope: 1 });
      const scope = { threadId: 'thread-1', executionId: 'execution-1' };
      for (const text of ['first', 'second']) {
        store.append({
          scope,
          eventType: 'agent:message',
          data: { text },
          durability: EventDurability.DURABLE,
        });
      }
      new RunnerEventPublisher({ send }, store).activated();

      const gap = messages.find((message) => message.gap);
      expect(gap?.scope).toEqual(scope);
      // The client encodes every message with JSON.stringify, which throws on a bigint.
      expect(() => JSON.stringify(messages)).not.toThrow();
    });

    test('sends the next executions when the server has answered the first batch', () => {
      const send = vi.fn(() => true);
      const store = backlog(130);
      const publisher = new RunnerEventPublisher({ send }, store);

      publisher.activated();
      expect(send).toHaveBeenCalledTimes(100);

      const firstBatch = sentScopes(send);
      for (const scope of firstBatch.slice(0, 99)) {
        publisher.receiveReceipt({ scope, failure: { code: PERMISSION_DENIED, retryable: false } });
      }
      expect(send).toHaveBeenCalledTimes(100);
      publisher.receiveReceipt({
        scope: firstBatch[99],
        accepted: { highestContiguousSequence: '1' },
      });

      expect(send).toHaveBeenCalledTimes(130);
      expect(new Set(sentScopes(send).map((scope) => scope.executionId)).size).toBe(130);
      expect(store.pendingScopes(200)).toHaveLength(30);
    });

    test('sends every page of an execution with more stored events than one page', () => {
      const send = vi.fn((_name: 'events', _message: RunnerGrpcWireMessage) => true);
      const store = new GrpcEventReplayStore(':memory:');
      const long = { threadId: 'thread-long', executionId: 'execution-long' };
      const short = { threadId: 'thread-short', executionId: 'execution-short' };
      for (let index = 0; index < 250; index += 1) {
        store.append({ scope: long, eventType: 'agent:chunk', data: { index }, durability: 2 });
      }
      store.append({ scope: short, eventType: 'agent:chunk', data: {}, durability: 2 });
      const publisher = new RunnerEventPublisher({ send }, store);
      const sequencesSent = () =>
        send.mock.calls
          .filter(([, message]) => message.scope.executionId === long.executionId)
          .map(([, message]) => Number(message.sequence));
      const accept = (sequence: number) =>
        publisher.receiveReceipt({
          scope: long,
          accepted: { highestContiguousSequence: String(sequence) },
        });

      publisher.activated();
      expect(sequencesSent()).toHaveLength(100);

      // The page is still in flight: nothing more is sent until its last receipt.
      for (let sequence = 1; sequence < 100; sequence += 1) accept(sequence);
      expect(sequencesSent()).toHaveLength(100);
      accept(100);
      expect(sequencesSent()).toHaveLength(200);
      for (let sequence = 101; sequence <= 200; sequence += 1) accept(sequence);
      for (let sequence = 201; sequence <= 250; sequence += 1) accept(sequence);

      expect(sequencesSent()).toEqual(Array.from({ length: 250 }, (_, index) => index + 1));
      expect(store.pendingScopes().map((scope) => scope.executionId)).toEqual([short.executionId]);
    });

    test('an execution is replayed once per session, and again after a reconnect', () => {
      const send = vi.fn(() => true);
      const publisher = new RunnerEventPublisher({ send }, backlog(1));

      publisher.activated();
      const [scope] = sentScopes(send);
      // Refused for now, but the events stay: nothing else to send in this session.
      publisher.receiveReceipt({ scope, failure: { code: 13, retryable: false } });
      expect(send).toHaveBeenCalledTimes(1);

      publisher.activated();
      expect(send).toHaveBeenCalledTimes(2);
    });

    test('discards a scope superseded by a higher server receipt instead of crashing', () => {
      const send = vi.fn(() => true);
      const store = new GrpcEventReplayStore(':memory:');
      const poisoned = { threadId: 'thread-poisoned', executionId: 'execution-poisoned' };
      const healthy = { threadId: 'thread-healthy', executionId: 'execution-healthy' };
      store.append({ scope: poisoned, eventType: 'agent:tool_output', data: {}, durability: 2 });
      store.append({ scope: poisoned, eventType: 'agent:result', data: {}, durability: 3 });
      store.append({ scope: healthy, eventType: 'agent:chunk', data: {}, durability: 2 });
      const publisher = new RunnerEventPublisher({ send }, store);

      publisher.activated();
      // Server already holds a higher sequence (e.g. 166) than this runner's next_sequence (3).
      expect(() =>
        publisher.receiveReceipt({
          scope: poisoned,
          accepted: { highestContiguousSequence: '166' },
        }),
      ).not.toThrow();

      // The poisoned events are discarded so restart won't crash-loop, while healthy scopes stay.
      expect(store.pendingScopes().map((scope) => scope.executionId)).toEqual([
        healthy.executionId,
      ]);
      // Subsequent duplicate receipts for the same superseded execution are also harmless.
      expect(() =>
        publisher.receiveReceipt({
          scope: poisoned,
          accepted: { highestContiguousSequence: '166' },
        }),
      ).not.toThrow();
    });

    test('rotates execution ID instead of restarting at sequence 1 if a live scope disappears', () => {
      const messages: RunnerGrpcWireMessage[] = [];
      const store = new GrpcEventReplayStore(':memory:');
      const publisher = new RunnerEventPublisher(
        {
          send: (_name, message) => {
            messages.push(message);
            return true;
          },
        },
        store,
      );

      publisher.publish({
        type: 'agent:init',
        threadId: 'thread-1',
        data: { tools: [], cwd: '/repo', model: 'sonnet' },
      });
      const firstScope = messages[0]!.scope as { threadId: string; executionId: string };
      expect(messages[0]!.sequence).toBe('1');
      publisher.receiveReceipt({
        scope: firstScope,
        accepted: { highestContiguousSequence: '1' },
      });

      // Simulate another process starting up and dropping settled scopes while this execution is live.
      expect(store.dropSettledScopes()).toBe(1);

      publisher.publish({
        type: 'agent:tool_output',
        threadId: 'thread-1',
        data: { toolCallId: 'tc-1', output: 'ok' },
      });
      const secondScope = messages[1]!.scope as { threadId: string; executionId: string };
      expect(secondScope.executionId).not.toBe(firstScope.executionId);
      expect(messages[1]!.sequence).toBe('1');
    });
  });

  test('unscoped browser-session events go out as user events once the server enables them', () => {
    const send = vi.fn(() => true);
    const store = new GrpcEventReplayStore(':memory:');
    const append = vi.spyOn(store, 'append');
    const publisher = new RunnerEventPublisher({ send }, store);
    const frame = {
      type: 'browser-session:frame',
      threadId: '',
      data: { sessionId: 'thread:t1', data: 'abc', timestamp: 1 },
    } satisfies WSEvent;

    publisher.publish(frame);
    expect(send).not.toHaveBeenCalled();

    publisher.setUserEventsEnabled(true);
    publisher.publish(frame);
    publisher.publish({ type: 'thread:updated', threadId: '', data: {} });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('events', {
      userEvent: {
        eventType: 'browser-session:frame',
        data: { sessionId: 'thread:t1', data: 'abc', timestamp: 1 },
      },
    });
    // Never stored for replay.
    expect(append).not.toHaveBeenCalled();
  });

  // Regression: clone progress went out thread-scoped as `clone:<id>`, which
  // the server refused, so the clone view never showed progress or finished.
  test('clone progress goes out as a user event, not a thread event', () => {
    const send = vi.fn(() => true);
    const store = new GrpcEventReplayStore(':memory:');
    const append = vi.spyOn(store, 'append');
    const publisher = new RunnerEventPublisher({ send }, store);
    publisher.setUserEventsEnabled(true);

    publisher.publish({
      type: 'clone:progress',
      threadId: '',
      data: { cloneId: 'c-1', phase: 'Clone complete', status: 'done', projectId: 'p-1' },
    });

    expect(send).toHaveBeenCalledWith('events', {
      userEvent: {
        eventType: 'clone:progress',
        data: { cloneId: 'c-1', phase: 'Clone complete', status: 'done', projectId: 'p-1' },
      },
    });
    expect(append).not.toHaveBeenCalled();
  });

  test('a change in a project repository goes out as a user event', () => {
    const send = vi.fn(() => true);
    const publisher = new RunnerEventPublisher({ send }, new GrpcEventReplayStore(':memory:'));
    publisher.setUserEventsEnabled(true);
    const data = { projectId: 'p-1', changed: ['history' as const] };

    publisher.publish({ type: 'git:refs-updated', threadId: '', data });

    expect(send).toHaveBeenCalledWith('events', {
      userEvent: { eventType: 'git:refs-updated', data },
    });
  });
});
