import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  MISSING_CHECKOUT_FINGERPRINT,
  checkoutFingerprint,
  selectChangedThreads,
} from '../../services/git-watcher-service.js';

type Meta = Parameters<typeof selectChangedThreads>[0][number][1];

function meta(fingerprint?: string): Meta {
  return { userId: 'u1', worktreePath: null, fingerprint };
}

describe('selectChangedThreads', () => {
  test('selects only threads whose fingerprint moved and stores the new ones', async () => {
    const a = meta('fa');
    const b = meta('fb');
    const fingerprints: Record<string, string> = { a: 'fa', b: 'fb2' };

    const changed = await selectChangedThreads(
      [
        ['a', a],
        ['b', b],
      ],
      async (id) => fingerprints[id],
    );

    expect(changed.map(([id]) => id)).toEqual(['b']);
    expect(b.fingerprint).toBe('fb2');
  });

  test('selects a thread seen for the first time', async () => {
    const changed = await selectChangedThreads([['a', meta()]], async () => 'fa');
    expect(changed).toHaveLength(1);
  });

  test('selects a thread whose fingerprint cannot be computed, every time', async () => {
    const a = meta('fa');
    expect(await selectChangedThreads([['a', a]], async () => null)).toHaveLength(1);
    expect(a.fingerprint).toBeUndefined();
    expect(await selectChangedThreads([['a', a]], async () => null)).toHaveLength(1);
  });

  test('a second pass with no changes selects nothing', async () => {
    const entries: Array<[string, Meta]> = [
      ['a', meta()],
      ['b', meta()],
    ];
    await selectChangedThreads(entries, async (id) => `f-${id}`);
    expect(await selectChangedThreads(entries, async (id) => `f-${id}`)).toEqual([]);
  });

  test('selects a thread whose worktree folder is gone once, not on every pass', async () => {
    const gone = join(tmpdir(), `funny-gone-worktree-${crypto.randomUUID()}`);
    const a = meta('fa');
    const fingerprint = () => checkoutFingerprint(gone, []);

    expect(await fingerprint()).toBe(MISSING_CHECKOUT_FINGERPRINT);
    expect(await selectChangedThreads([['a', a]], fingerprint)).toHaveLength(1);
    expect(await selectChangedThreads([['a', a]], fingerprint)).toHaveLength(0);
  });
});
