/**
 * The `to-board` skill (openspec board-artifacts): its reference is generated
 * from the Whiteboard package the server validates with. It fails when the
 * committed file is stale, when it names a field funny boards refuse, or when
 * its block kinds differ from the ones the server accepts.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { BOARD_BLOCK_TYPES } from '@funny/shared/contracts/artifacts';

import {
  boardEditKinds,
  boardSkillReference,
  withBoardReference,
} from '../../services/artifacts/board-skill.js';

const SKILL = resolve(
  import.meta.dir,
  '..',
  '..',
  '..',
  '..',
  '..',
  'skills',
  'to-board',
  'SKILL.md',
);
const UNITS = ['step', 'flow_node', 'flow_edge'];

describe('to-board skill', () => {
  const reference = boardSkillReference();

  test('the committed skill holds the generated reference (bun run generate:board-skill)', () => {
    const committed = readFileSync(SKILL, 'utf8');
    expect(withBoardReference(committed, reference)).toBe(committed);
  });

  test('it lists exactly the block kinds the server accepts, and their units', () => {
    const listed = [...reference.matchAll(/^- ([a-z_]+) \{/gm)].map((match) => match[1]);
    expect(listed.filter((kind) => !UNITS.includes(kind ?? '')).sort()).toEqual(
      [...BOARD_BLOCK_TYPES].sort(),
    );
  });

  test('it names no field funny boards refuse', () => {
    expect(reference).not.toMatch(/anchor|pins|source|attachments/);
  });

  test('every edit kind of Whiteboard is described', () => {
    for (const kind of boardEditKinds()) {
      expect(reference).toContain(`{"type":"${kind}"`);
    }
  });
});
