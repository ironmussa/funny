import { describe, expect, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { reloadOnSecondCopy } from './single-copy';

describe('reloadOnSecondCopy', () => {
  test('reloads the page when a hot update evaluates the module again', () => {
    const reload = mock();
    // Vite hands the same `data` to every copy of a module.
    const data = {};
    reloadOnSecondCopy({ data }, reload);
    expect(reload).not.toHaveBeenCalled();

    reloadOnSecondCopy({ data }, reload);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('does nothing outside the dev server', () => {
    const reload = mock();
    reloadOnSecondCopy(undefined, reload);
    reloadOnSecondCopy(undefined, reload);
    expect(reload).not.toHaveBeenCalled();
  });

  // Without it, an answer written to the old copy only shows after a refresh.
  test('the thread store is guarded, with its own hot context', () => {
    const source = readFileSync(new URL('../stores/thread-store.ts', import.meta.url), 'utf8');
    expect(source).toContain('reloadOnSecondCopy(import.meta.hot, () => reloadKeepingDrafts());');
  });
});
