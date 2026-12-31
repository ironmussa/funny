#!/usr/bin/env bun
/**
 * Fitness function: one module answers which threads the user has on screen
 * (GLOSSARY.md → "Threads on screen", packages/client/CLAUDE.md → "Focused thread").
 *
 * `packages/client/src/lib/thread-focus.ts` combines the URL with the grid's
 * selection; React code asks `useFocusedThreadId()`. A site that combined them
 * itself forgot one of the two, or fell back to the thread store's
 * `selectedThreadId` / `activeThread`, which name the LAST thread opened: it
 * then acted on a thread no longer on screen. This fails on:
 *
 * - `gridSelectedThreadId` read outside the module, its hook, its store and the
 *   grid's own components;
 * - `useActiveThreadId` (the URL alone) outside the thread view it renders;
 * - `setThreadRoute` outside the two route hooks;
 * - a read of the last thread opened (`.selectedThreadId`, `readActiveThreadView`,
 *   `useActiveThreadView`, `.activeThread` of the store) outside `stores/`, but
 *   for the files that mean exactly that (`LAST_THREAD`).
 *
 * Tests and stories are exempt. Exits non-zero on violation; `--self-test`
 * checks the fixtures.
 */

import { join } from 'node:path';

import { scanSources, stripComments } from './walk-sources';

const ROOT = join(import.meta.dir, '..', '..');
const CLIENT = 'packages/client/src/';
const OWNER = 'lib/thread-focus.ts';
const HOOK = 'hooks/use-focused-thread-id.ts';
const EXCLUDED_FILES = /\.(test|spec|stories)\.tsx?$/;

/** Files that work with the last thread opened, on screen or not. */
const LAST_THREAD = [
  // Escape in All threads goes back to it.
  'components/all-threads/use-escape-to-last-thread.ts',
  // These two views fill the window: they offer to act on the thread just left.
  'components/WorkflowsSettings.tsx',
  'components/code-tour/CodeToursView.tsx',
  // They load the thread the URL names, and compare it with the loaded one.
  'hooks/use-thread-project-sync.ts',
  'navigation/go-to-thread.ts',
];

interface Rule {
  read: RegExp;
  allowed: (file: string) => boolean;
  advice: string;
}

const ASK = `ask ${CLIENT}${OWNER} (or useFocusedThreadId)`;

const RULES: Rule[] = [
  {
    read: /\bgridSelectedThreadId\b/g,
    allowed: (file) =>
      [OWNER, HOOK, 'stores/ui-store.ts', 'stores/ui-state-sync.ts'].includes(file) ||
      file === 'components/LiveColumnsView.tsx' ||
      file.startsWith('components/live-columns/'),
    advice: ASK,
  },
  {
    read: /\buseActiveThreadId\b/g,
    allowed: (file) =>
      [
        HOOK,
        'hooks/use-active-thread-id.ts',
        'hooks/use-display-thread-id.ts',
        'hooks/use-thread-data.ts',
        'components/ThreadView.tsx',
      ].includes(file),
    advice: ASK,
  },
  {
    read: /\bsetThreadRoute\b/g,
    allowed: (file) =>
      [OWNER, 'hooks/use-route-sync.ts', 'hooks/use-mobile-navigation.ts'].includes(file),
    advice: 'the URL alone moves the focus: navigate instead',
  },
  {
    read: /\.selectedThreadId\b|\breadActiveThreadView\b|\buseActiveThreadView\b|\buseThreadStore\(\(?\w+\)?\s*=>\s*\w+\.activeThread\b|\buseThreadStore\.getState\(\)\.activeThread\b/g,
    allowed: (file) =>
      file.startsWith('stores/') ||
      // Its own field of a grid change, not the store's.
      file === 'components/live-columns/use-grid-reveal-column.ts' ||
      LAST_THREAD.includes(file),
    advice: `this is the last thread opened, maybe not on screen; ${ASK}`,
  },
];

/** Violations for one source file (repo-relative path). */
export function classify(path: string, source: string): string[] {
  const file = path.slice(CLIENT.length);
  const code = stripComments(source);
  return RULES.filter((rule) => !rule.allowed(file)).flatMap((rule) =>
    [...code.matchAll(rule.read)].map((match) => {
      const line = code.slice(0, match.index).split('\n').length;
      return `${path}:${line}: \`${match[0]}\`: ${rule.advice}`;
    }),
  );
}

function runSelfTest(): void {
  const hook = `${CLIENT}hooks/x.ts`;
  const allowed: Array<[string, string]> = [
    [`${CLIENT}${OWNER}`, 'useUIStore.getState().gridSelectedThreadId'],
    [`${CLIENT}stores/x.ts`, 'if (state.selectedThreadId === threadId) return;'],
    [`${CLIENT}components/live-columns/x.tsx`, 'useUIStore((s) => s.gridSelectedThreadId)'],
    [`${CLIENT}${LAST_THREAD[0]}`, 'threadStore.selectedThreadId'],
    [hook, 'const id = focusedThreadId();'],
    [hook, '// gridSelectedThreadId used to be read here'],
    [hook, 'useThreadStore.setState({ selectedThreadId: null, activeThread: null });'],
    [hook, 'const { activeThread } = props;'],
  ];
  const forbidden: Array<[string, string]> = [
    [hook, 'const id = useUIStore((s) => s.gridSelectedThreadId);'],
    [hook, 'const id = useActiveThreadId();'],
    [hook, 'setThreadRoute({ threadId: null, grid: false });'],
    [hook, 'useThreadStore.getState().selectedThreadId === threadId'],
    [hook, 'const t = readActiveThreadView(useThreadStore.getState());'],
    [hook, 'useThreadStore((s) => s.activeThread?.id ?? null)'],
    [hook, 'const active = useThreadStore.getState().activeThread;'],
  ];
  for (const [file, source] of allowed) {
    const v = classify(file, source);
    if (v.length)
      throw new Error(`self-test: expected no violation for ${source}:\n${v.join('\n')}`);
  }
  for (const [file, source] of forbidden) {
    if (classify(file, source).length === 0) {
      throw new Error(`self-test: expected a violation for ${file}: ${source}`);
    }
  }
  console.log('thread focus self-test ok');
}

function main(): void {
  if (process.argv.includes('--self-test')) runSelfTest();
  const violations = scanSources(ROOT, [CLIENT.slice(0, -1)], EXCLUDED_FILES, classify);
  if (violations.length > 0) {
    console.error(`Threads on screen decided outside ${OWNER}:\n${violations.join('\n')}`);
    process.exit(1);
  }
  console.log('thread focus ok');
}

main();
