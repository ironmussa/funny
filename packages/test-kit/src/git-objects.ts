import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Writes files that, once added, put a repository over a `gc.auto` of 1: git
 * estimates its loose objects from those whose hash starts with 17, so every
 * file is one of them.
 */
export function writeFilesOverGcThreshold(directory: string): void {
  let files = 0;
  for (let i = 0; files < 5; i++) {
    const content = `loose ${i}`;
    const hash = createHash('sha1').update(`blob ${content.length}\0${content}`).digest('hex');
    if (hash.startsWith('17')) writeFileSync(join(directory, `${files++}.txt`), content);
  }
}

/**
 * Options of the `git` that commits those files. A commit starts git's
 * automatic maintenance, detached, with thresholds other than `gc.auto`: git
 * 2.55.0 packs these few files, while the test already runs.
 */
export const WITHOUT_MAINTENANCE: readonly string[] = ['-c', 'maintenance.auto=false'];
