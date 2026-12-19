/**
 * Drawing a board leaves funny's own theme alone (openspec board-artifacts):
 * the canvas's theme tokens, scoped by `BoardCanvas`, sit on its root only,
 * so `--accent`, `--font-sans` and the other names funny also uses keep
 * funny's values everywhere else, before, during and after a board is shown.
 */
import { describe, expect, test } from 'bun:test';

import { SCOPED_BOARD_THEME_CSS } from '@/components/board/BoardCanvas';

describe('scoped board theme', () => {
  test('no rule is left on :root, and its tokens are on the canvas root', () => {
    expect(SCOPED_BOARD_THEME_CSS).not.toContain(':root');
    const withoutFonts = SCOPED_BOARD_THEME_CSS.replaceAll(/@font-face\{[^}]*\}/g, '');
    const selectors = [...withoutFonts.matchAll(/([^{}]+)\{/g)].map((match) => match[1]?.trim());
    expect(selectors).toEqual(['.review-canvas-root']);
    expect(SCOPED_BOARD_THEME_CSS).toContain('--accent:');
  });
});
