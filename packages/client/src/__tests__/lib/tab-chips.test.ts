import { expect, test } from 'bun:test';

const css = await Bun.file(new URL('../../globals.css', import.meta.url).pathname).text();

// The tabs were filled with the strip's gray and had no outline, so they did
// not read as chips. Dockview paints a tab from these variables with a rule
// more specific than ours, so the fill must be set there.
test('a dock tab is an outlined chip on the background of its column, the active one filled as a selected thread', () => {
  const theme = css.match(/^\.dockview-theme-funny \{([\s\S]*?)^\}/m)?.[1] ?? '';
  const column = theme.match(/--dv-group-view-background-color: (.*);/)?.[1] ?? '';
  const fills = (panel: string) =>
    [...css.matchAll(new RegExp(`-${panel}panel-tab-background-color: (.*);`, 'g'))].map(
      (m) => m[1],
    );
  expect(column).not.toBe('');
  expect(fills('hidden')).toContain(column);
  // In the focused group and the others; no theme sets its own.
  const selected = 'hsl(var(--sidebar-selected, var(--accent)))';
  expect(fills('visible')).toEqual([selected, selected]);

  const tab = css.match(/\.dv-tabs-container > \.dv-tab \{([\s\S]*?)\}/)?.[1];
  expect(tab).toContain('border: 1px solid hsl(var(--border));');
  const active = css.match(/> \.dv-tab\.dv-active-tab \{([\s\S]*?)\}/)?.[1];
  expect(active).toContain(
    'border-color: hsl(var(--dock-tab-active-border, var(--foreground) / 0.5));',
  );
});

// The hidden close button kept its room, so every tab was wider than its text.
test('the close button takes no room in the tab', () => {
  const close = css.match(
    /^\.dockview-theme-funny \.dv-tab \[data-tab-close\] \{([\s\S]*?)\}/m,
  )?.[1];
  expect(close).toContain('position: absolute;');
});

// A click leaves the focus on the tab, so with `:focus-within` the button stayed on it.
test('the close button goes with the pointer after a click on the tab', () => {
  const shown = css.match(/\.dv-tab:is\((.*?)\) \[data-tab-close\] \{\s*opacity: 1;/)?.[1];
  expect(shown).toBe(':hover, :focus-visible');
});

// Only Minimal painted its sides; the other themes left them on the thread's background.
test("the workbench has the sidebar's gray in every theme", () => {
  const surface = css.match(/^ {2}\.right-panel-surface \{([\s\S]*?)\}/m)?.[1];
  expect(surface).toContain('--background: var(--sidebar-background);');
  const group = css.match(
    /^ {2}\.dockview-theme-funny \.dv-groupview:has\(\.dv-funny-right-tab\) \{([\s\S]*?)\}/m,
  )?.[1];
  expect(group).toContain('--dv-group-view-background-color: hsl(var(--sidebar-background));');
});

// The terminal's bar was 34px with 24px tabs beside the workbench's 40px and 28px.
test("the terminal's tab bar has the height and text of the other docks", () => {
  expect(css.match(/--dv-tabs-and-actions-container-height:/g)).toHaveLength(1);
  expect(css.match(/--dv-tab-font-size:/g)).toHaveLength(1);
  const bottomRules = [...css.matchAll(/\[data-bottom-group\][^{}]*\{([^}]*)\}/g)].map((m) => m[1]);
  expect(bottomRules.length).toBeGreaterThan(0);
  for (const rule of bottomRules) expect(rule).not.toMatch(/height|font-size/);
});
