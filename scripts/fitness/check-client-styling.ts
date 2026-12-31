#!/usr/bin/env bun
/**
 * Fitness function: client UI follows the font size setting and the theme
 * (packages/client/CLAUDE.md, "Respect the global font size setting and theme"; issue #229).
 *
 * Fails, in `packages/client/src` (tests and stories exempt), on:
 * - `text-[Npx]`: a pixel font size ignores Settings > Appearance. Use the rem
 *   steps (`text-4xs` … `text-compact`, `text-xs`, …) or the `*_FONT_SIZE_PX`
 *   scales from `stores/settings-store`.
 * - `fontSize: 12` / `fontSize: '12px'`: same, in a style or chart prop.
 * - A Tailwind arbitrary color (`text-[#fafafa]`, `bg-[rgb(…)]`) or an inline
 *   `color` / `backgroundColor` / `fill` / `stroke` literal: use a theme class
 *   or variable (`text-foreground`, `var(--terminal-green)`, …).
 * - `defineTheme(` outside `lib/monaco-theme.ts`: Monaco themes are global, so
 *   a second definition of a name changes every editor that uses it.
 * - A native `title=` on an HTML element: the browser's tooltip ignores the
 *   theme and the font size and does not animate like the app's. Use
 *   `WithTooltip` (or `Tooltip`) from `components/ui/tooltip`. An `<iframe>`
 *   (its accessible name) and an `<img>` (a Markdown image's own title) keep theirs.
 * - A focus style of its own (`focus-visible:ring-1`, `focus:outline-hidden`, …):
 *   the app has one focus ring, drawn in `globals.css` in the theme's `--ring`. Use
 *   `focus-ring-outset`, `focus-ring-within` or `outline-hidden` (see there).
 * - A height class (`h-8`, `size-6`, `h-[30px]`) on a control (a field, a button,
 *   a toggle group, a tab list): its height comes from `size` / `variant`, 32px in a form and
 *   28px in a toolbar (packages/client/CLAUDE.md, "Control heights"). A `bare` input has no frame
 *   of its own, so the control around it sets the height.
 *
 * A deliberate exception carries `ui-rules-allow: <reason>` in a comment on
 * the same line or the line above. Exits non-zero on violation;
 * `--self-test` checks the fixtures.
 */

import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { stripComments, walkSources } from './walk-sources';

const ROOT = join(import.meta.dir, '..', '..');
const SCANNED = 'packages/client/src';
const MONACO_THEME_OWNER = 'packages/client/src/lib/monaco-theme.ts';
const ALLOW = 'ui-rules-allow:';

const COLOR_UTILITY =
  '(?:bg|text|border(?:-[trblxy])?|fill|stroke|ring|outline|decoration|from|via|to|shadow|caret|accent|divide|placeholder)';

interface Rule {
  pattern: RegExp;
  message: string;
  appliesTo?: (file: string) => boolean;
}

const RULES: Rule[] = [
  {
    pattern: /\btext-\[\d+(?:\.\d+)?px\]/g,
    message:
      'pixel font size; use text-4xs / text-3xs / text-2xs / text-compact / text-xs … (rem, follows the font size setting)',
  },
  {
    pattern: /\bfontSize:\s*(?:\d|['"`]\d+(?:\.\d+)?px['"`])/g,
    message:
      'pixel font size; use a rem value or the *_FONT_SIZE_PX scales in stores/settings-store',
  },
  {
    pattern: new RegExp(`\\b${COLOR_UTILITY}-\\[(?:#|rgba?\\(|hsla?\\(\\d)`, 'g'),
    message: 'hardcoded color class; use a theme class or a theme variable',
  },
  {
    pattern:
      /\b(?:color|backgroundColor|background|borderColor|fill|stroke):\s*['"`](?:#[0-9a-fA-F]{3,8}|rgba?\(|black\b|white\b)/g,
    message: 'hardcoded inline color; use a theme variable (hsl(var(--…)) / var(--…))',
  },
  {
    // Only the attribute is matched (lookbehind), so its own line carries the allow comment.
    pattern: /(?<=<(?!iframe\b|img\b)[a-z][a-z0-9]*\b[^<>{}]*(?:\{[^{}]*\}[^<>{}]*)*)\btitle=/g,
    message:
      'native title tooltip; use WithTooltip / Tooltip from components/ui/tooltip (themed, scaled, animated)',
  },
  {
    pattern: /\bfocus(?:-visible|-within)?:!?(?:ring|outline|border|shadow)\b[\w/[\]-]*/g,
    message:
      'own focus style; globals.css draws the one focus ring (focus-ring-outset / focus-ring-within / outline-hidden adjust it)',
  },
  {
    pattern: /\bdefineTheme\s*\(/g,
    message: `Monaco theme defined outside ${MONACO_THEME_OWNER}; use defineFunnyDarkTheme / monacoThemeFor`,
    appliesTo: (file) => file !== MONACO_THEME_OWNER,
  },
];

const CONTROL_TAG =
  /<(?:Input|SelectTrigger|SearchBar|Button|TooltipIconButton|CopyButton|ToggleGroup|ToggleGroupItem|TabsList|TabsTrigger)(?=[\s/>])/g;
const CONTROL_HEIGHT =
  /(?<![\w:-])(?:(?:min-|max-)?h|size)-(?:\d[\d.]*|\[[^\]]+\]|full|px)(?![\w-])/;
const UI_PRIMITIVES = 'packages/client/src/components/ui/';

/** Where the opening tag that starts at `start` ends (its `>`, not an arrow's). */
function openingTagEnd(code: string, start: number): number {
  let depth = 0;
  for (let i = start; i < code.length; i++) {
    const char = code[i];
    if (char === '{') depth++;
    else if (char === '}') depth--;
    else if (char === '>' && depth === 0) return i;
  }
  return code.length;
}

/** Height classes set by hand on a control: its `size` decides the height. */
function* controlHeights(file: string, code: string): Generator<{ index: number; text: string }> {
  if (file.startsWith(UI_PRIMITIVES)) return;
  for (const { index } of code.matchAll(CONTROL_TAG)) {
    const tag = code.slice(index, openingTagEnd(code, index));
    if (/\bvariant="bare/.test(tag)) continue;
    const height = CONTROL_HEIGHT.exec(tag);
    if (height) yield { index: index + height.index, text: height[0] };
  }
}

/** Violations for one source file (repo-relative path). */
export function classify(file: string, source: string): string[] {
  const rawLines = source.split('\n');
  const code = stripComments(source);
  const violations: string[] = [];
  const report = (index: number, text: string, message: string) => {
    const line = code.slice(0, index).split('\n').length;
    const allowed =
      rawLines[line - 1]?.includes(ALLOW) || (line > 1 && rawLines[line - 2]?.includes(ALLOW));
    if (!allowed) violations.push(`${file}:${line}: \`${text}\` — ${message}`);
  };
  for (const rule of RULES) {
    if (rule.appliesTo && !rule.appliesTo(file)) continue;
    for (const match of code.matchAll(rule.pattern)) report(match.index, match[0], rule.message);
  }
  for (const { index, text } of controlHeights(file, code)) {
    report(
      index,
      text,
      'control height set by hand; leave the default size (32px) in a form, use size="xs" / "icon-xs" (28px) in a toolbar, a panel or a row',
    );
  }
  return violations;
}

function runSelfTest(): void {
  const file = 'packages/client/src/components/X.tsx';
  const allowed: Array<[string, string]> = [
    [file, '<span className="text-2xs text-muted-foreground" />'],
    [file, '<span className="text-[length:var(--diff-font-size)]" />'],
    [file, "const s = { fontSize: '0.75rem', fill: 'hsl(var(--muted-foreground))' };"],
    [file, 'fontSize: EDITOR_FONT_SIZE_PX[size],'],
    [file, '<span className="text-[var(--terminal-green)]" />'],
    [file, "// text-[10px] used to be here\nconst a = 'https://x.dev/#a';"],
    [file, "// ui-rules-allow: iOS zoom\nmobile && 'text-[16px]',"],
    [file, "mobile && 'text-[16px]', // ui-rules-allow: iOS zoom"],
    [MONACO_THEME_OWNER, "monaco.editor.defineTheme('funny-dark', data);"],
    [file, 'const project = { color: project.color };'],
    [file, '<iframe src={url} title={label} />'],
    [file, '<img src={src} alt="" title={title} />'],
    [file, '<EmptyState title="Nothing here" />'],
    [file, '<SettingRow\n  title={t("a")}\n/>'],
    [file, '<span title="x" /> // ui-rules-allow: native tooltip needed'],
  ];
  allowed.push([
    file,
    '<button className="focus-ring-outset focus-visible:bg-accent outline-hidden" />',
  ]);
  allowed.push(
    [file, '<Input size="xs" className="w-40" onChange={(e) => set(e.target.value)} />'],
    [file, '<Input variant="bare" className="h-11" />'],
    [file, '<Input className="flex-1" />\n<div className="h-6" />'],
    [file, '<Button size="icon-xs"><X className="size-3.5" /></Button>'],
    [file, '<TabsList className="h-auto w-full" />'],
    ['packages/client/src/components/ui/search-bar.tsx', '<Input className="h-7" />'],
  );
  const forbidden: Array<[string, string, string]> = [
    [file, '<Input\n  onChange={(e) => set(e.target.value)}\n  className="h-8 w-16"\n/>', 'h-8'],
    [file, '<SelectTrigger className="w-20 h-[30px]">', 'h-[30px]'],
    [file, '<Button size="icon" className="size-6 shrink-0">', 'size-6'],
    [file, "<SearchBar className={cn('h-7', wide)} />", 'h-7'],
    [file, '<span className="text-[10px]" />', 'text-[10px]'],
    [file, '<span className="text-[11.5px] font-mono" />', 'text-[11.5px]'],
    [file, 'tick={{ fontSize: 11 }}', 'fontSize: 1'],
    [file, "wrapperStyle={{ fontSize: '12px' }}", "fontSize: '12px'"],
    [file, '<pre className="text-[#fafafa]" />', 'text-[#'],
    [file, '<div className="bg-[#1e1e2e]" />', 'bg-[#'],
    [file, '<div className="border-l-[rgb(1,2,3)]" />', 'border-l-[rgb('],
    [file, "style={{ backgroundColor: '#FFE500', color: 'black' }}", "backgroundColor: '#"],
    [file, "monaco.editor.defineTheme('funny-dark', {", 'defineTheme'],
    [file, '<button className="focus-visible:ring-1" />', 'focus-visible:ring-1'],
    [file, '<div className="focus-within:border-ring" />', 'focus-within:border-ring'],
    [file, '<a className="focus:outline-hidden" />', 'focus:outline-hidden'],
    [file, '<span className="truncate" title={name}>', 'title='],
    [file, '<button\n  type="button"\n  onClick={() => go(a)}\n  title={label}\n>', 'title='],
  ];
  for (const [f, source] of allowed) {
    const v = classify(f, source);
    if (v.length)
      throw new Error(`self-test: expected no violation for ${f}: ${source}\n${v.join('\n')}`);
  }
  for (const [f, source, needle] of forbidden) {
    const v = classify(f, source);
    if (!v.some((m) => m.includes(needle))) {
      throw new Error(`self-test: expected a \`${needle}\` violation for ${f}: ${source}`);
    }
  }
  const [first] = classify(file, 'const a = 1;\n\nconst b = "text-[9px]";');
  if (!first?.startsWith(`${file}:3:`)) throw new Error(`self-test: wrong line in ${first}`);
  console.log('client styling self-test ok');
}

function main(): void {
  if (process.argv.includes('--self-test')) runSelfTest();
  const violations: string[] = [];
  for (const abs of walkSources(join(ROOT, SCANNED), /\.(test|stories)\.tsx?$/)) {
    const file = relative(ROOT, abs).split(sep).join('/');
    violations.push(...classify(file, readFileSync(abs, 'utf8')));
  }
  if (violations.length > 0) {
    console.error(
      `Client styling rules (font size setting, theme, one Monaco theme):\n${violations.join('\n')}`,
    );
    process.exit(1);
  }
  console.log('client styling ok');
}

main();
