import { expect, test } from 'bun:test';

import type { MessageImage } from '@funny/shared';

import { type LocalMessage, mergeMessagesById } from '@/stores/thread-store-messages';

const DATA = 'ZmFrZSBpbWFnZQ==';
const pasted: MessageImage = {
  type: 'image',
  source: { type: 'base64', media_type: 'image/png', data: DATA },
};
const reference = (base64Length: number): MessageImage => ({
  type: 'image',
  source: { type: 'url', media_type: 'image/png', url: '/api/image', base64Length },
});
const message = (id: string, second: number, image: MessageImage): LocalMessage => ({
  id,
  threadId: 't1',
  role: 'user',
  content: 'look',
  images: [image],
  timestamp: new Date(second * 1000).toISOString(),
});

test('the stored copy of a pasted image replaces its local echo', () => {
  // The echo is dated after the stored copy: only their match removes it.
  const echo = message('optimistic-1', 20, pasted);
  const merged = mergeMessagesById([echo], [message('m1', 10, reference(DATA.length))]);
  expect(merged.map((m) => m.id)).toEqual(['m1']);
});

test('the same text with another image is another message', () => {
  const echo = message('optimistic-1', 20, pasted);
  const merged = mergeMessagesById([echo], [message('m1', 10, reference(999))]);
  expect(merged.map((m) => m.id)).toEqual(['m1', 'optimistic-1']);
});
