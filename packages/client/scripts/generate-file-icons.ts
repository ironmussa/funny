/**
 * Writes `src/lib/file-icons.generated.json`: the icons of the vscode-icons set
 * that `src/lib/file-icons.tsx` names, and nothing else.
 *
 * The whole set is 1,564 icons and 3.7 MB of JSON, which the browser kept in
 * memory to show about forty of them. Run this after adding an icon name to
 * `file-icons.tsx` (`bun run generate:file-icons`); a test fails while the
 * generated file is out of date.
 */
import { readFile, writeFile } from 'fs/promises';
import { fileURLToPath } from 'url';

const ICON_PREFIX = 'vscode-icons';
const ICON_NAME = /vscode-icons:([a-z0-9-]+)/g;

/** One icon of an Iconify set: its SVG body, and its size when it is not the set's. */
interface IconData {
  body: string;
  width?: number;
  height?: number;
}

interface IconSet {
  prefix: string;
  icons: Record<string, IconData>;
  aliases?: Record<string, { parent: string }>;
  width?: number;
  height?: number;
}

export interface FileIconSubset {
  prefix: string;
  icons: Record<string, IconData>;
  width?: number;
  height?: number;
}

/** The icon names a source file refers to, sorted. */
export function fileIconNamesIn(source: string): string[] {
  const names = new Set<string>();
  for (const match of source.matchAll(ICON_NAME)) names.add(match[1]);
  return [...names].sort();
}

/**
 * The subset of `full` with the icons `source` names. An alias is written as
 * the icon it points to. Throws on a name the set does not have, so a typo is
 * caught here and not as a missing icon on screen.
 */
export function buildFileIconSubset(source: string, full: IconSet): FileIconSubset {
  const icons: Record<string, IconData> = {};
  for (const name of fileIconNamesIn(source)) {
    const icon = full.icons[name] ?? full.icons[full.aliases?.[name]?.parent ?? ''];
    if (!icon) throw new Error(`${ICON_PREFIX} has no icon named "${name}"`);
    icons[name] = icon;
  }
  return { prefix: ICON_PREFIX, icons, width: full.width, height: full.height };
}

export const FILE_ICONS_SOURCE = fileURLToPath(
  new URL('../src/lib/file-icons.tsx', import.meta.url),
);
export const FILE_ICONS_GENERATED = fileURLToPath(
  new URL('../src/lib/file-icons.generated.json', import.meta.url),
);

if (import.meta.main) {
  const { default: full } = await import('@iconify-json/vscode-icons/icons.json');
  const subset = buildFileIconSubset(await readFile(FILE_ICONS_SOURCE, 'utf8'), full);
  await writeFile(FILE_ICONS_GENERATED, `${JSON.stringify(subset, null, 2)}\n`);
  process.stdout.write(
    `Wrote ${Object.keys(subset.icons).length} icons to ${FILE_ICONS_GENERATED}\n`,
  );
}
