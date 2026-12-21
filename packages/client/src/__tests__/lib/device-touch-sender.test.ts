import { describe, expect, test } from 'bun:test';

import type { DeviceTouchOp } from '@funny/shared/device-touch';
import { err, ok, type Result } from 'neverthrow';

import { createTouchSender } from '@/lib/device-touch-sender';

/** A runner whose answers the test releases one at a time. */
function heldRunner() {
  const calls: DeviceTouchOp[][] = [];
  const answers: Array<(res: Result<unknown, { message: string }>) => void> = [];
  return {
    calls,
    send: (ops: DeviceTouchOp[]) => {
      calls.push(ops);
      return new Promise<Result<unknown, { message: string }>>((resolve) => answers.push(resolve));
    },
    answer: async (res: Result<unknown, { message: string }> = ok(true)) => {
      answers.shift()?.(res);
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

const down = (x: number): DeviceTouchOp => ({ kind: 'down', points: [{ x, y: 0 }] });
const move = (x: number): DeviceTouchOp => ({ kind: 'move', points: [{ x, y: 0 }] });

describe('createTouchSender', () => {
  test('one request at a time; the moves that piled up meanwhile go as the last one', async () => {
    const runner = heldRunner();
    const sender = createTouchSender({ send: runner.send, onError: () => {}, minIntervalMs: 0 });

    sender.push(down(1));
    sender.push(move(2));
    sender.push(move(3));
    sender.push(move(4));
    expect(runner.calls).toEqual([[down(1)]]);

    await runner.answer();
    expect(runner.calls[1]).toEqual([move(4)]);
    sender.push({ kind: 'up' });
    await runner.answer();
    expect(runner.calls[2]).toEqual([{ kind: 'up' }]);
  });

  test('a failed gesture shows one error and sends nothing more of it until the next down', async () => {
    const runner = heldRunner();
    const errors: string[] = [];
    const sender = createTouchSender({
      send: runner.send,
      onError: (m) => errors.push(m),
      minIntervalMs: 0,
    });

    sender.push(down(1));
    sender.push(move(2));
    await runner.answer(err({ message: 'A pinch needs two fingers' }));
    sender.push(move(3));
    sender.push({ kind: 'up' });
    expect(runner.calls).toHaveLength(1);
    expect(errors).toEqual(['A pinch needs two fingers']);

    sender.push(down(5));
    expect(runner.calls[1]).toEqual([down(5)]);
  });

  test('a fast runner still gets at most one request per interval; the moves between are merged', async () => {
    const calls: DeviceTouchOp[][] = [];
    const sender = createTouchSender({
      send: async (ops) => {
        calls.push(ops);
        return ok(true);
      },
      onError: () => {},
      minIntervalMs: 40,
    });
    sender.push(down(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let x = 2; x <= 6; x++) sender.push(move(x));
    await new Promise((resolve) => setTimeout(resolve, 10));
    // The runner answered at once, but the next request waits for its turn.
    expect(calls).toEqual([[down(1)]]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toEqual([[down(1)], [move(6)]]);
  });

  test('tells when a sent batch ended a gesture', async () => {
    const runner = heldRunner();
    const sent: DeviceTouchOp[][] = [];
    const sender = createTouchSender({
      send: runner.send,
      onError: () => {},
      onSent: (ops) => sent.push(ops),
      minIntervalMs: 0,
    });
    sender.push(down(1));
    await runner.answer();
    expect(sent).toEqual([[down(1)]]);
  });
});
