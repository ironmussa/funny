import { describe, expect, test } from 'bun:test';

import { buildVirtualRows, withUnseenDivider } from '@/components/thread/message-list-rows';
import type { RenderItem } from '@/lib/render-items';

const message = (id: string, role: string): RenderItem => ({
  type: 'message',
  msg: { id, role, content: id, timestamp: '2026-10-30T20:00:00.000Z' },
});
const call = (id: string) => ({ id, name: 'Read', input: '{}' });

const items: RenderItem[] = [
  message('u1', 'user'),
  message('a1', 'assistant'),
  { type: 'toolcall-group', name: 'Read', calls: [call('c1'), call('c2')] },
  message('u2', 'user'),
  message('a2', 'assistant'),
];
const keysWith = (unseenIds?: string[]) =>
  withUnseenDivider(buildVirtualRows(items), items, unseenIds).map((row) => row.key);

describe('withUnseenDivider', () => {
  test('no line without anything unseen', () => {
    expect(keysWith()).not.toContain('unseen-divider');
    expect(keysWith([])).not.toContain('unseen-divider');
  });

  test('goes right before the first unseen row', () => {
    expect(keysWith(['a2'])).toEqual([
      'u1',
      'a1',
      'c1',
      'turn-end-u1',
      'u2',
      'unseen-divider',
      'a2',
    ]);
  });

  test('goes before a whole group when only its last calls are new', () => {
    expect(keysWith(['c2', 'a2']).indexOf('unseen-divider')).toBe(2);
  });

  test('passes over an item with no row, and shows nothing when none has one', () => {
    expect(keysWith(['sub-agent-call', 'a2']).indexOf('unseen-divider')).toBe(5);
    expect(keysWith(['sub-agent-call'])).not.toContain('unseen-divider');
  });
});
