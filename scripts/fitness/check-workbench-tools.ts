#!/usr/bin/env bun
/**
 * Fitness function: the workbench controller is the one writer of tool tabs
 * (openspec `unified-tool-workbench`, design decision 8).
 *
 * Dockview owns which tool tabs are open and
 * `packages/client/src/components/workbench/` is the only code that adds,
 * focuses or closes them (`openTool`, `closeTool`, …). This fails on:
 * - a `tool:` panel id written outside that folder (building one means adding
 *   or finding a tab behind the controller's back); `lib/dockview-right-panels.ts`
 *   only reads the prefix;
 * - an import of a module the workbench replaced: the per-dock open stores
 *   (`files-panel-store`, `lanes-panel-store`, `dock-open-store`) and the tool
 *   rail (`components/tool-rail`).
 *
 * Tests, test fixtures and stories are exempt. Exits non-zero on violation;
 * `--self-test` checks the fixtures.
 */

import { join } from 'node:path';

import { scanSources, stripComments } from './walk-sources';

const ROOT = join(import.meta.dir, '..', '..');
const SCANNED = 'packages/client/src';
const OWNER_DIR = 'packages/client/src/components/workbench/';
const PREFIX_READERS = new Set(['packages/client/src/lib/dockview-right-panels.ts']);
const TOOL_ID = /['"`]tool:/g;
const RETIRED =
  /from\s+['"]@\/(stores\/(files-panel-store|lanes-panel-store|dock-open-store)|components\/tool-rail[^'"]*)['"]/g;

const lineOf = (code: string, index: number) => code.slice(0, index).split('\n').length;

/** Violations for one source file (repo-relative path). */
export function classify(file: string, source: string): string[] {
  const code = stripComments(source);
  const violations: string[] = [];
  if (!file.startsWith(OWNER_DIR) && !PREFIX_READERS.has(file)) {
    for (const match of code.matchAll(TOOL_ID)) {
      violations.push(
        `${file}:${lineOf(code, match.index)}: builds a \`tool:\` panel id outside ${OWNER_DIR} (open, focus and close tools through the workbench controller)`,
      );
    }
  }
  for (const match of code.matchAll(RETIRED)) {
    violations.push(
      `${file}:${lineOf(code, match.index)}: imports \`@/${match[1]}\`, which the workbench replaced (openTool / isToolOpen)`,
    );
  }
  return violations;
}

function runSelfTest(): void {
  const app = 'packages/client/src/App.tsx';
  const allowed: Array<[string, string]> = [
    [`${OWNER_DIR}workbench-controller.ts`, "const PANEL_PREFIX = 'tool:';"],
    ['packages/client/src/lib/dockview-right-panels.ts', "id.startsWith('tool:')"],
    [app, "openTool('changes');"],
    [app, "// the old 'tool:changes' id"],
    [app, "import { openTool } from '@/components/workbench/workbench-controller';"],
  ];
  const forbidden: Array<[string, string, string]> = [
    [app, "api.addPanel({ id: 'tool:files' });", 'tool:'],
    [app, 'api.getPanel(`tool:${id}`)?.api.close();', 'tool:'],
    [app, "import { useFilesPanelStore } from '@/stores/files-panel-store';", 'files-panel-store'],
    [app, "import { ToolRail } from '@/components/tool-rail/ToolRail';", 'tool-rail'],
  ];
  const failures = [
    ...allowed.flatMap(([file, source]) =>
      classify(file, source).map((v) => `unexpected violation: ${v}`),
    ),
    ...forbidden.flatMap(([file, source, name]) =>
      classify(file, source).some((m) => m.includes(name)) ? [] : [`missed ${name}: ${source}`],
    ),
  ];
  if (failures.length > 0) throw new Error(`self-test:\n${failures.join('\n')}`);
  const [first] = classify(app, "const a = 1;\n\nconst id = 'tool:x';");
  if (!first?.startsWith(`${app}:3:`)) throw new Error(`self-test: wrong line in ${first}`);
  console.log('workbench tools self-test ok');
}

function main(): void {
  if (process.argv.includes('--self-test')) runSelfTest();
  // Test fixtures build ids on purpose, like the tests.
  const violations = scanSources(ROOT, [SCANNED], /\.(test|stories)\.tsx?$/, (file, source) =>
    file.includes('/test-fixtures/') ? [] : classify(file, source),
  );
  if (violations.length > 0) {
    console.error(`Workbench tool tabs written outside ${OWNER_DIR}:\n${violations.join('\n')}`);
    process.exit(1);
  }
  console.log('workbench tools ok');
}

main();
