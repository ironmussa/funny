import { describe, expect, test } from 'bun:test';

import { createPreparationStatus } from '../../services/thread-service/preparation-status.js';

describe('preparation status (worktree-setup-queue, D6)', () => {
  test('creating, queued with its place, running, done', () => {
    const status = createPreparationStatus();
    status.begin('t1');
    expect(status.get('t1')).toEqual({ phase: 'creating' });
    status.queued('t1', 'setup', 2);
    expect(status.get('t1')).toEqual({ phase: 'queued', queue: 'setup', position: 2 });
    status.queued('t1', 'setup', 1);
    expect(status.get('t1')).toEqual({ phase: 'queued', queue: 'setup', position: 1 });
    status.observe('t1', 'cmd:bun install', 'running');
    expect(status.get('t1')).toEqual({ phase: 'running' });
    status.end('t1', 'done');
    expect(status.get('t1')).toEqual({ phase: 'done' });
  });

  test('an unknown thread has no record', () => {
    expect(createPreparationStatus().get('nope')).toBeNull();
  });

  test('an ended preparation is forgotten after a while', () => {
    let now = 0;
    const status = createPreparationStatus(() => now);
    status.begin('old');
    status.end('old', 'failed');
    now = 11 * 60_000;
    status.begin('new');
    expect(status.get('old')).toBeNull();
    expect(status.get('new')).toEqual({ phase: 'creating' });
  });
});
