import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

const mocks = (() => ({
  emitToUser: vi.fn(),
}))();

mock.module('../../services/ws-broker.js', () => ({ wsBroker: { emitToUser: mocks.emitToUser } }));
mock.module('../../lib/telemetry.js', () => ({
  metric: vi.fn(),
  startSpan: vi.fn(() => ({ end: vi.fn() })),
}));

import { notifyStatusChanged } from '../../routes/git/helpers.js';

const TREE = { key: 'p1:/tree', changed: ['files' as const] };
const ROOT = { key: 'p1:root', changed: ['files' as const] };

describe('notifyStatusChanged', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.emitToUser.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  test('names the folder for the client to read again', () => {
    notifyStatusChanged('u1', 'p1', [TREE], 't1')();
    expect(mocks.emitToUser).not.toHaveBeenCalled();

    vi.advanceTimersByTime(250);
    expect(mocks.emitToUser).toHaveBeenCalledWith('u1', {
      type: 'git:refs-updated',
      threadId: 't1',
      data: { projectId: 'p1', changed: ['status'], checkouts: [TREE] },
    });
  });

  test('coalesces changes from one project into one project-wide hint', () => {
    notifyStatusChanged('u1', 'p1', [TREE], 't1')();
    notifyStatusChanged('u1', 'p1', [ROOT], 't2')();
    notifyStatusChanged('u1', 'p1', [TREE], 't1')();
    vi.advanceTimersByTime(250);

    expect(mocks.emitToUser).toHaveBeenCalledTimes(1);
    expect(mocks.emitToUser).toHaveBeenCalledWith('u1', {
      type: 'git:refs-updated',
      threadId: '',
      data: { projectId: 'p1', changed: ['status'], checkouts: [TREE, ROOT] },
    });
  });

  test('keeps hints for different users and projects apart', () => {
    notifyStatusChanged('u1', 'p1', [ROOT])();
    notifyStatusChanged('u2', 'p1', [ROOT])();
    notifyStatusChanged('u1', 'p2', [ROOT])();
    vi.advanceTimersByTime(250);
    expect(mocks.emitToUser).toHaveBeenCalledTimes(3);
  });
});
