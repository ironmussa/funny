import { afterEach, expect, mock, test, vi } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A removed worktree was scanned every 2 s for as long as its provider lived:
// 305 `walkDirectoryTree readdir failed` warnings in 10 minutes.
const walkDirectoryTree = vi.fn(async () => ['a.txt']);
mock.module('../../utils/git-files.js', () => ({ walkDirectoryTree }));

const { createTgrepProjectSearchProvider } =
  await import('../../services/tgrep-project-search-provider.js');

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

test('stops refreshing the file list once the checkout is removed', async () => {
  root = mkdtempSync(join(tmpdir(), 'funny-tgrep-missing-'));
  writeFileSync(join(root, 'a.txt'), '');
  const provider = (
    await createTgrepProjectSearchProvider(root, {
      stateDir: join(tmpdir(), 'funny-tgrep-missing-state'),
      refreshIntervalMs: 10,
      createSearch: () => ({ search: vi.fn(), dispose: vi.fn() }),
    })
  )._unsafeUnwrap();
  try {
    rmSync(root, { recursive: true, force: true });
    walkDirectoryTree.mockClear();
    await Bun.sleep(80);

    expect(walkDirectoryTree).not.toHaveBeenCalled();
    expect(provider.health().scanState).toBe('failed');
  } finally {
    provider.dispose();
  }
});
