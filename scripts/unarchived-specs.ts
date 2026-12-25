// The check of `.funny/automations/unarchived-specs.yaml`: prints the name of
// each openspec change whose tasks are all done and that is not archived, one
// per line. `openspec list` knows it too, but it is not installed everywhere.
//
//   bun scripts/unarchived-specs.ts

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** A task in a list, or a heading that ends in its mark. */
const TASK = /^(?:\s*[-*] \[([ xX])\]|#+ .*\[([ xX])\]\s*$)/gm;

/** Whether a `tasks.md` has tasks and none is open. */
function isFinished(tasks: string): boolean {
  const marks = [...tasks.matchAll(TASK)].map((match) => match[1] ?? match[2]);
  return marks.length > 0 && !marks.includes(' ');
}

/** The finished changes of `changesDir`, whose `archive` folder is not one. */
export function unarchivedChanges(changesDir: string): string[] {
  return readdirSync(changesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'archive')
    .map((entry) => entry.name)
    .filter((name) => {
      const tasks = join(changesDir, name, 'tasks.md');
      return existsSync(tasks) && isFinished(readFileSync(tasks, 'utf8'));
    })
    .sort();
}

if (import.meta.main) {
  for (const name of unarchivedChanges(join(import.meta.dir, '..', 'openspec', 'changes'))) {
    console.log(name);
  }
}
