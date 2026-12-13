#!/usr/bin/env bun
/**
 * Fitness function: portal imports stay inside `packages/client/src/components/ui/`.
 *
 * The Electron embedded browser relies on the shadcn wrappers in `components/ui/`
 * registering open overlays with `browser-overlay-registry.ts` so native views
 * freeze and hide behind menus/dialogs/popovers. A direct `@radix-ui/*-portal`
 * import outside `components/ui/` would bypass that registry and draw under
 * the native tab.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(import.meta.dir, '..', '..');
const CLIENT_SRC = join(ROOT, 'packages', 'client', 'src');
const DIRECT_PORTAL_IMPORT_RE = /(?:from\s+|import\s*\()['"]@radix-ui\/[a-z0-9-]*portal['"]/;

const SOURCE_FILE_RE = /^(?!.*(?:__tests__|node_modules)).*(?<!\.test)\.tsx?$/;

function walkFiles(dir: string): string[] {
  const entries = readdirSync(dir, { recursive: true, encoding: 'utf8' });
  return entries.flatMap((rel) => (SOURCE_FILE_RE.test(rel) ? [join(dir, rel)] : []));
}

export function findDirectPortalImports(
  files: readonly { path: string; content: string }[],
): string[] {
  const violations: string[] = [];
  for (const file of files) {
    const normalized = file.path.replace(/\\/g, '/');
    if (normalized.includes('/components/ui/')) continue;
    if (DIRECT_PORTAL_IMPORT_RE.test(file.content)) {
      violations.push(normalized);
    }
  }
  return violations;
}

function runSelfTest(): void {
  const bad = findDirectPortalImports([
    {
      path: 'packages/client/src/components/SomeMenu.tsx',
      content: `import * as Portal from '@radix-ui/react-portal';`,
    },
    {
      path: 'packages/client/src/components/ui/dialog.tsx',
      content: `import * as Portal from '@radix-ui/react-portal';`,
    },
  ]);
  if (bad.length !== 1 || bad[0] !== 'packages/client/src/components/SomeMenu.tsx') {
    throw new Error(`check-portal-imports self-test failed: ${JSON.stringify(bad)}`);
  }
  console.log('portal-imports self-test ok');
}

if (process.argv.includes('--self-test')) {
  runSelfTest();
}

const files = walkFiles(CLIENT_SRC).map((full) => ({
  path: relative(ROOT, full),
  content: readFileSync(full, 'utf8'),
}));

const violations = findDirectPortalImports(files);
if (violations.length > 0) {
  console.error('Direct @radix-ui/*-portal imports found outside components/ui/:');
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}

console.log('portal imports ok — all portal wrappers stay inside components/ui/');
