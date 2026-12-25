import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { unarchivedChanges } from '../unarchived-specs';

const dir = mkdtempSync(join(tmpdir(), 'unarchived-specs-'));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('only the changes with every task done, in order', () => {
  const change = (name: string, tasks?: string) => {
    mkdirSync(join(dir, name), { recursive: true });
    if (tasks !== undefined) writeFileSync(join(dir, name, 'tasks.md'), tasks);
  };
  change('z-done', '# Tasks\n- [x] 1.1 a\n- [X] 1.2 b\n');
  change('a-done', '- [x] 1.1 a\n  * [x] nested\n');
  change('open', '- [x] 1.1 a\n- [ ] 1.2 b\n');
  change('nested-open', '- [x] 1.1 a\n  - [ ] nested\n');
  change('headings', '## ~~Task 1: a~~ [x]\n\n## Task 2 [x]\n');
  change('open-heading', '## Task 1 [x]\n## Task 2 [ ]\n');
  change('no-list', '# Tasks\n');
  change('no-file');
  change('archive', '- [x] 1.1 a\n');
  expect(unarchivedChanges(dir)).toEqual(['a-done', 'headings', 'z-done']);
});
