/**
 * Whiteboard's canvas and its theme (openspec board-artifacts).
 *
 * - Every block kind the server accepts (the shared fixtures its tests use) is
 *   read by the canvas's `boardView` without throwing, so the two pinned
 *   Whiteboard packages cannot drift apart unnoticed.
 * - `theme.css` holds only font faces and one `:root` of tokens, which funny
 *   moves onto the canvas root; a release that adds any other global rule
 *   fails here before it reaches funny's interface.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { boardView } from '@dev.fast/canvas';
import { ACCEPTED_BOARD_BLOCKS } from '@funny/shared/contracts/board-fixtures';

const require = createRequire(import.meta.url);

describe('board canvas compatibility', () => {
  test('every block kind the server accepts is read by the canvas', () => {
    let n = 0;
    for (const [kind, block] of Object.entries(ACCEPTED_BOARD_BLOCKS)) {
      n += 1;
      const document = [{ id: `b-${n}`, ...block }];
      expect(() =>
        boardView({
          reviewId: 'r',
          version: 1,
          title: kind,
          document,
          createdAt: '2026-12-18T00:00:00.000Z',
        }),
      ).not.toThrow();
    }
  });

  test('a document the canvas cannot read throws, so the test above can fail', () => {
    expect(() =>
      boardView({
        reviewId: 'r',
        version: 1,
        title: 'bad',
        document: [{ id: 'x', type: 'no_such_block' }],
        createdAt: '2026-12-18T00:00:00.000Z',
      }),
    ).toThrow();
  });

  test('theme.css declares nothing global but font faces and one :root of tokens', () => {
    const css = readFileSync(require.resolve('@dev.fast/canvas/theme.css'), 'utf8');
    const withoutFonts = css.replaceAll(/@font-face\{[^}]*\}/g, '');
    const rules = [...withoutFonts.matchAll(/([^{}]+)\{/g)].map((match) => match[1]?.trim());
    expect(rules).toEqual([':root']);
    // The rewrite BoardCanvas applies finds it.
    expect(css.split(':root{')).toHaveLength(2);
  });

  test('canvas.css styles nothing outside the canvas root but font faces', () => {
    const css = readFileSync(require.resolve('@dev.fast/canvas/canvas.css'), 'utf8');
    const scope = css.indexOf('@scope (.review-canvas-root)');
    expect(scope).toBeGreaterThanOrEqual(0);
    expect(
      css
        .slice(0, scope)
        .replaceAll(/@font-face\{[^}]*\}/g, '')
        .trim(),
    ).toBe('');
    let depth = 0;
    let end = -1;
    for (let i = css.indexOf('{', scope); i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      if (css[i] === '}' && (depth -= 1) === 0) {
        end = i;
        break;
      }
    }
    expect(css.slice(end + 1).trim()).toBe('');
  });
});
