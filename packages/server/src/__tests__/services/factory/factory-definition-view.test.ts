/**
 * The definition the factory settings show: the last one read, at once, while
 * GitHub is asked again; a change tells the browser to read the settings again.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { createDefinitionView } from '../../../services/factory/engine/factory-definition-view.js';
import type { LoadedFactoryDefinition } from '../../../services/factory/flow/index.js';
import {
  clearFactoryChangeListeners,
  onFactoryChange,
  type FactoryChangeNotice,
} from '../../../services/factory/notices/index.js';

const at = (commit: string): LoadedFactoryDefinition => ({
  status: 'absent',
  commit,
  definition: null,
});

let notices: FactoryChangeNotice[];
beforeEach(() => {
  notices = [];
  onFactoryChange((notice) => notices.push(notice));
});
afterEach(() => clearFactoryChangeListeners());

/** A view whose reads answer when the test says so. */
function setup() {
  const reads: Array<(loaded: LoadedFactoryDefinition | null) => void> = [];
  const view = createDefinitionView(() => new Promise((resolve) => reads.push(resolve)));
  const read = () => view('f1', 'p1', 'u1');
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { reads, view, read, settle };
}

describe('createDefinitionView', () => {
  test('the first read waits; the next answers with it before GitHub does', async () => {
    const { reads, read, settle } = setup();
    const first = read();
    reads[0]?.(at('a'));
    expect(await first).toEqual(at('a'));

    expect(await read()).toEqual(at('a'));
    expect(reads).toHaveLength(2);
    reads[1]?.(at('a'));
    await settle();
    expect(notices).toEqual([]);
  });

  test('a definition that changed is announced, and is the next answer', async () => {
    const { reads, read, settle } = setup();
    const first = read();
    reads[0]?.(at('a'));
    await first;

    await read();
    reads[1]?.(at('b'));
    await settle();
    expect(notices).toEqual([{ factoryId: 'f1', kind: 'settings' }]);
    expect(await read()).toEqual(at('b'));
  });

  test('a definition that cannot be read any more is not kept', async () => {
    const { reads, read, settle } = setup();
    const first = read();
    reads[0]?.(at('a'));
    await first;

    await read();
    reads[1]?.(null);
    await settle();
    expect(notices).toHaveLength(1);
    const next = read();
    reads[2]?.(null);
    expect(await next).toBeNull();
    expect(notices).toHaveLength(1);
  });

  test('a project whose factory was never saved is read every time', async () => {
    const { reads, view } = setup();
    for (const commit of ['a', 'b']) {
      const read = view(null, 'p1', 'u1');
      reads.at(-1)?.(at(commit));
      expect(await read).toEqual(at(commit));
    }
    expect(notices).toEqual([]);
  });
});
