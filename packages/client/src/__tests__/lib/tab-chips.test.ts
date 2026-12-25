import { expect, test } from 'bun:test';

const css = await Bun.file(new URL('../../globals.css', import.meta.url).pathname).text();

// The tabs were filled with the strip's gray and had no outline, so they did
// not read as chips. Dockview paints a tab from these variables with a rule
// more specific than ours, so the fill must be set there.
test('a dock tab is an outlined chip on the background of its column', () => {
  const theme = css.match(/^\.dockview-theme-funny \{([\s\S]*?)^\}/m)?.[1] ?? '';
  const column = theme.match(/--dv-group-view-background-color: (.*);/)?.[1] ?? '';
  const fills = [...theme.matchAll(/panel-tab-background-color: (.*);/g)].map((m) => m[1]);
  expect(column).not.toBe('');
  expect(fills).toEqual([column, column, column, column]);

  const tab = css.match(/\.dv-tabs-container > \.dv-tab \{([\s\S]*?)\}/)?.[1];
  expect(tab).toContain('border: 1px solid hsl(var(--border));');
});
