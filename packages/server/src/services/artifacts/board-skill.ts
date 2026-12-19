/**
 * The block reference of the `to-board` skill (openspec board-artifacts),
 * generated from the same Whiteboard package the server validates with, so
 * the agent is never told a field the server refuses. Whiteboard's reference
 * describes source anchors and pins, which funny boards refuse in v1: they
 * are taken out here, and a test fails if one survives.
 */

import { componentReference, editSchema, type Edit } from '@dev.fast/whiteboard-document';
import { BOARD_BLOCK_TYPES } from '@funny/shared/contracts/artifacts';

const BOARD_REFERENCE_START =
  '<!-- board-reference:start (generated: bun run generate:board-skill) -->';
const BOARD_REFERENCE_END = '<!-- board-reference:end -->';

/** What each edit kind does, keyed by Whiteboard's edit type. */
const EDIT_KINDS: Record<Edit['type'], string> = {
  insert:
    '`{"type":"insert","content":<block>,"parentId"?,"afterId"?}`: a block at the end, after `afterId`, or inside `parentId` (a section, a callout, or a diagram for one of its units: a `step`, `flow_node` or `flow_edge`). A new flow node may bring its edge: `"link":{"from":"<key>"}`.',
  replace: '`{"type":"replace","targetId":"<id>","content":<block>}`: a whole block or unit.',
  update: '`{"type":"update","targetId":"<id>","changes":{...}}`: some fields of a block or unit.',
  move: '`{"type":"move","targetId":"<id>","parentId"?,"afterId"?}`: a block or unit, elsewhere.',
  remove: '`{"type":"remove","targetId":"<id>"}`: a block or unit.',
};

/** Whiteboard's edit kinds, in its order. */
export const boardEditKinds = (): Edit['type'][] =>
  editSchema.options.map((option) => option.shape.type.value);

/** The generated part of `skills/to-board/SKILL.md`. */
export function boardSkillReference(): string {
  const components = componentReference([...BOARD_BLOCK_TYPES])
    .replace(/^## Components\n\n.*\n/, '')
    .replaceAll(/[,;] pins\?/g, '')
    .replace(
      'exactly one of source: anchor or anchor[] (at most 4), explanation, or code',
      'exactly one of explanation (a string) or code',
    )
    .replace(/^A step's source is .*\n/m, '')
    .replace('attachments?: {label, sources: anchor[]}[], ', '')
    .trim();
  const edits = boardEditKinds().map((kind) => `- ${EDIT_KINDS[kind]}`);
  return [
    BOARD_REFERENCE_START,
    '',
    '### Blocks',
    '',
    `Each block is one JSON object named by its \`type\`. Fields, with \`?\` for optional:`,
    '',
    components,
    '',
    '### Edits',
    '',
    ...edits,
    '',
    BOARD_REFERENCE_END,
  ].join('\n');
}

/** `skill` with its generated part replaced by `reference`. */
export function withBoardReference(skill: string, reference: string): string {
  const start = skill.indexOf(BOARD_REFERENCE_START);
  const end = skill.indexOf(BOARD_REFERENCE_END);
  if (start < 0 || end < start) return `${skill.trimEnd()}\n\n${reference}\n`;
  return `${skill.slice(0, start)}${reference}${skill.slice(end + BOARD_REFERENCE_END.length)}`;
}
