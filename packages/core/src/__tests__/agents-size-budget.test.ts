/**
 * Size budget of the agent adapters split in #541: the files that
 * `eslint/max-lines` (800) flagged must stay within the limit of
 * `oxlint.config.ts`. Lines are counted like the rule does with
 * `skipBlankLines` and `skipComments`: blank lines and lines holding only a
 * comment do not count.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

const AGENTS_DIR = join(import.meta.dir, '..', 'agents');
const MAX_FILE_LINES = 800;

function readAgentFile(name: string): string[] {
  return readFileSync(join(AGENTS_DIR, name), 'utf-8').split('\n');
}

/** Lines that hold code: not blank, not inside or made only of a comment. */
function countCodeLines(lines: string[]): number {
  let inBlockComment = false;
  let count = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (inBlockComment) {
      if (!line.includes('*/')) continue;
      inBlockComment = false;
      if (line.endsWith('*/')) continue;
      count++;
      continue;
    }
    if (line === '' || line.startsWith('//')) continue;
    if (line.startsWith('/*')) {
      if (!line.includes('*/')) inBlockComment = true;
      else if (!line.endsWith('*/')) count++;
      continue;
    }
    count++;
  }
  return count;
}

describe('agent adapter size budget (#541)', () => {
  for (const file of ['generic-acp.ts', 'sdk-claude.ts']) {
    test(`${file} stays within ${MAX_FILE_LINES} code lines`, () => {
      expect(countCodeLines(readAgentFile(file))).toBeLessThanOrEqual(MAX_FILE_LINES);
    });
  }
});
