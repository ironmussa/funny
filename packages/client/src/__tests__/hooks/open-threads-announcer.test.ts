import { expect, test } from 'bun:test';

import { createSetSync } from '@/hooks/open-threads-announcer';

test('only what changed is announced, and what is open can be announced again', () => {
  const calls: string[] = [];
  const open = createSetSync({
    add: (id) => calls.push(`open ${id}`),
    remove: (id) => calls.push(`close ${id}`),
  });

  open.sync(new Set(['a', 'b']));
  open.sync(new Set(['a', 'b']));
  open.sync(new Set(['b', 'c']));

  expect(calls).toEqual(['open a', 'open b', 'close a', 'open c']);
  expect(open.current()).toEqual(['b', 'c']);
});
