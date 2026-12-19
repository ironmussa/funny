import { describe, expect, test } from 'bun:test';

import { BOARD_BLOCK_TYPES } from '@funny/shared/contracts/artifacts';
import { ACCEPTED_BOARD_BLOCKS } from '@funny/shared/contracts/board-fixtures';
/**
 * Board documents (openspec board-artifacts): Whiteboard's package parses,
 * applies and validates each edit; funny refuses what it cannot draw without
 * the code (block kinds outside the v1 list, source anchors, pins,
 * `whiteboard:` links) and documents over 512 KB. Input arrives as the
 * agent's JSON text.
 */
import type { JsonObject } from '@funny/shared/json';

import {
  applyBoardEdit,
  initialBoardDocument,
  parseBoardBlocks,
  parseBoardEdit,
  type BoardDocument,
} from '../../services/artifacts/board-document.js';

const sequence = {
  type: 'sequence',
  title: 'Login',
  actors: { b: 'Browser', s: 'Server' },
  steps: [{ from: 'b', to: 's', label: 'POST', explanation: 'Sends the form.' }],
};
const flow = { type: 'flow_diagram', title: 'Flow', nodes: [{ key: 'a', label: 'A' }], edges: [] };

const blocksOf = (blocks: JsonObject[]) =>
  parseBoardBlocks(JSON.stringify(blocks)).andThen(initialBoardDocument);
const start = (blocks: JsonObject[]) => blocksOf(blocks)._unsafeUnwrap();
/** An edit as the agent sends it, parsed and applied. */
const edit = (document: BoardDocument, value: JsonObject) =>
  parseBoardEdit(JSON.stringify(value)).andThen((parsed) => applyBoardEdit(document, parsed));
const idOf = (document: BoardDocument, index = 0) => document[index]?.id ?? '';

describe('board documents', () => {
  test('every fixture block is accepted, and the fixtures cover every kind of the list', () => {
    expect(Object.keys(ACCEPTED_BOARD_BLOCKS).sort()).toEqual([...BOARD_BLOCK_TYPES].sort());
    for (const block of Object.values(ACCEPTED_BOARD_BLOCKS)) {
      expect(blocksOf([block]).isOk()).toBe(true);
    }
  });

  test('a new board gives every block and unit an id', () => {
    const [diagram] = start([flow]);
    expect(diagram?.id).toBeString();
    expect(JSON.stringify(diagram)).toMatch(/"id":"node-/);
  });

  test('a node inserted into a flow diagram is accepted, with the edge it brings', () => {
    const document = start([flow]);
    const result = edit(document, {
      type: 'insert',
      parentId: idOf(document),
      content: { type: 'flow_node', key: 'b', label: 'B', link: { from: 'a' } },
    })._unsafeUnwrap();
    expect(result.applied.type).toBe('flow_node');
    expect(result.applied.linkId).toBeString();
    expect(result.summary).toMatchObject({
      type: 'insert',
      blockId: idOf(document),
      kind: 'flow_node',
    });
    // The edit worked on a copy: the document it started from is unchanged.
    expect(JSON.stringify(document)).not.toContain('"key":"b"');
  });

  test('a step naming an unknown actor is refused with the validator message', () => {
    const result = edit([], {
      type: 'insert',
      content: { ...sequence, steps: [{ from: 'b', to: 'x', label: 'l', explanation: 'e' }] },
    });
    expect(result._unsafeUnwrapErr()).toContain('Unknown component name: x');
  });

  test('a code peek is refused as a kind funny boards do not hold', () => {
    const result = edit([], { type: 'insert', content: { type: 'code_peek', title: 't' } });
    expect(result._unsafeUnwrapErr()).toContain('"code_peek" blocks are not available');
  });

  test('a kind outside the list inside a section is refused too', () => {
    const result = edit([], {
      type: 'insert',
      content: {
        type: 'section',
        title: 's',
        children: [{ type: 'image', assetId: 'a', alt: 'x' }],
      },
    });
    expect(result._unsafeUnwrapErr()).toContain('"image" blocks are not available');
  });

  test('a step with a source anchor is refused, naming the field', () => {
    const result = edit([], {
      type: 'insert',
      content: { ...sequence, steps: [{ from: 'b', to: 's', label: 'l', source: 'head/a.ts#L1' }] },
    });
    expect(result._unsafeUnwrapErr()).toContain('.source');
  });

  test('an update that adds a source anchor is refused', () => {
    const document = start([sequence]);
    const stepId = JSON.stringify(document).match(/"id":"(step-[^"]+)"/)?.[1] ?? '';
    const result = edit(document, {
      type: 'update',
      targetId: stepId,
      changes: { source: 'head/a.ts#L1' },
    });
    expect(result.isErr()).toBe(true);
  });

  test('whiteboard: links and pins are refused', () => {
    expect(
      blocksOf([
        { type: 'markdown', markdown: '[x](whiteboard:source/head/a.ts#L1-L2)' },
      ])._unsafeUnwrapErr(),
    ).toContain('whiteboard:');
    expect(
      blocksOf([
        { type: 'markdown', markdown: 'x', pins: { repositoryId: 'r', head: 'h' } },
      ])._unsafeUnwrapErr(),
    ).toContain('pins');
  });

  test('a document over 512 KB is refused, saying how large it is', () => {
    const big = { type: 'markdown', markdown: 'x'.repeat(600 * 1024) };
    expect(blocksOf([big])._unsafeUnwrapErr()).toContain('at most 512 KB');
  });

  test('an edit of an element that does not exist, and text that is not JSON, are refused', () => {
    expect(edit([], { type: 'remove', targetId: 'nope' })._unsafeUnwrapErr()).toContain(
      'does not exist',
    );
    expect(parseBoardEdit('{').isErr()).toBe(true);
    expect(parseBoardEdit('  ')._unsafeUnwrapErr()).toBe('The edit is empty');
    expect(parseBoardBlocks('{}')._unsafeUnwrapErr()).toContain('list of blocks');
  });
});
