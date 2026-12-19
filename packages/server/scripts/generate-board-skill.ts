/**
 * Regenerate the block reference of `skills/to-board/SKILL.md` from the
 * Whiteboard package the server validates with (openspec board-artifacts).
 * `board-skill.test.ts` fails while the committed file differs.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { boardSkillReference, withBoardReference } from '../src/services/artifacts/board-skill.js';

const path = resolve(import.meta.dir, '..', '..', '..', 'skills', 'to-board', 'SKILL.md');
writeFileSync(path, withBoardReference(readFileSync(path, 'utf8'), boardSkillReference()));
process.stdout.write(`Wrote ${path}\n`);
