import { describe, expect, test } from 'bun:test';

import { pendingToolCallIds } from '@/lib/pending-tool-calls';

const user = (id: string) => ({ id, role: 'user', toolCalls: [] });
const assistant = (
  id: string,
  toolCalls: { id: string; output?: string; parentToolCallId?: string }[],
) => ({ id, role: 'assistant', toolCalls });

const pending = (messages: Parameters<typeof pendingToolCallIds>[0], status = 'running') => [
  ...pendingToolCallIds(messages, status),
];

describe('pendingToolCallIds', () => {
  test('a call without output in the last assistant message is in progress', () => {
    expect(pending([user('u1'), assistant('a1', [{ id: 'bash' }])])).toEqual(['bash']);
  });

  test('nothing is in progress unless the thread runs', () => {
    const messages = [user('u1'), assistant('a1', [{ id: 'bash' }])];
    for (const status of ['completed', 'stopped', 'waiting', 'idle', undefined]) {
      expect(pendingToolCallIds(messages, status).size).toBe(0);
    }
  });

  test('a call with output is done', () => {
    expect(pending([user('u1'), assistant('a1', [{ id: 'bash', output: 'ok' }])])).toEqual([]);
  });

  test('parallel calls of one message are in progress together', () => {
    const messages = [
      user('u1'),
      assistant('a1', [{ id: 'b1' }, { id: 'b2', output: 'x' }, { id: 'b3' }]),
    ];
    expect(pending(messages)).toEqual(['b1', 'b3']);
  });

  test('a call that ended without output is done once the agent made a later call', () => {
    const messages = [
      user('u1'),
      assistant('a1', [{ id: 'mkdir' }]),
      assistant('a2', [{ id: 'ls' }]),
    ];
    expect(pending(messages)).toEqual(['ls']);
  });

  test('a call from an earlier turn is done', () => {
    const messages = [user('u1'), assistant('a1', [{ id: 'old' }]), user('u2')];
    expect(pending(messages)).toEqual([]);
  });

  test('a subagent stays in progress while its own calls come in later messages', () => {
    const messages = [
      user('u1'),
      assistant('a1', [{ id: 'task' }]),
      assistant('s1', [{ id: 'c1', parentToolCallId: 'task' }]),
      assistant('s2', [{ id: 'c2', parentToolCallId: 'task' }]),
    ];
    expect(pending(messages)).toEqual(['task', 'c2']);
  });

  test('the calls of a finished subagent are done', () => {
    const messages = [
      user('u1'),
      assistant('a1', [{ id: 'task', output: 'report' }]),
      assistant('s1', [{ id: 'c1', parentToolCallId: 'task' }]),
    ];
    expect(pending(messages)).toEqual([]);
  });
});
