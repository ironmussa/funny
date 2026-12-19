/**
 * The notices module (openspec factory-change-events, D1): a synchronous
 * in-process pub/sub so every factory writer can emit a change notice and the
 * relay can coalesce them.
 */
import { afterEach, describe, expect, test } from 'bun:test';

import {
  clearFactoryChangeListeners,
  noticeFactoryChange,
  onFactoryChange,
  type FactoryChangeNotice,
} from '../../../services/factory/notices/index.js';

afterEach(() => clearFactoryChangeListeners());

describe('noticeFactoryChange', () => {
  test('delivers to a subscribed listener', () => {
    const received: FactoryChangeNotice[] = [];
    onFactoryChange((n) => received.push(n));

    noticeFactoryChange({ factoryId: 'f1', runId: 'r1', kind: 'run' });

    expect(received).toEqual([{ factoryId: 'f1', runId: 'r1', kind: 'run' }]);
  });

  test('delivers to multiple listeners', () => {
    const a: FactoryChangeNotice[] = [];
    const b: FactoryChangeNotice[] = [];
    onFactoryChange((n) => a.push(n));
    onFactoryChange((n) => b.push(n));

    noticeFactoryChange({ factoryId: 'f1', kind: 'gate' });

    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
  });

  test('a throwing listener does not break other listeners', () => {
    const received: FactoryChangeNotice[] = [];
    onFactoryChange(() => {
      throw new Error('boom');
    });
    onFactoryChange((n) => received.push(n));

    noticeFactoryChange({ factoryId: 'f1', kind: 'finding' });

    expect(received).toHaveLength(1);
  });

  test('unsubscribe removes the listener', () => {
    const received: FactoryChangeNotice[] = [];
    const unsub = onFactoryChange((n) => received.push(n));

    noticeFactoryChange({ factoryId: 'f1', kind: 'run' });
    unsub();
    noticeFactoryChange({ factoryId: 'f1', kind: 'run' });

    expect(received).toHaveLength(1);
  });

  test('no listeners is a no-op', () => {
    expect(() => noticeFactoryChange({ factoryId: 'f1', kind: 'approval' })).not.toThrow();
  });

  test('clearFactoryChangeListeners removes all listeners', () => {
    const received: FactoryChangeNotice[] = [];
    onFactoryChange((n) => received.push(n));
    clearFactoryChangeListeners();

    noticeFactoryChange({ factoryId: 'f1', kind: 'run' });

    expect(received).toHaveLength(0);
  });
});
