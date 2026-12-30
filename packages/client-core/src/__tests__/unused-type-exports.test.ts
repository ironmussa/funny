// Regression test for #729: five types used only inside their own module were
// exported, and `fallow dead-code` reported them as unused type exports.
//
// It runs the repository's fallow on the whole project, as
// no-runtime-typeof-scope.test.ts runs its linter, since only the import graph
// tells that an export has no consumer. Other unused types are not its concern:
// the fallow audit (git hooks and CI) stops new ones.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// packages/client-core/src/__tests__ → the repository root.
const ROOT = join(import.meta.dir, '..', '..', '..', '..');
const MODULE_PRIVATE_TYPES = [
  'packages/client/src/data/runner/hooks.ts:ProjectSandbox',
  'packages/client/src/i18n/config.ts:SupportedLanguage',
  'packages/client/src/lib/api/system.ts:AcpModelsResponse',
  'packages/client/src/stores/thread-history-store.ts:ThreadHistoryEntry',
  'packages/core/src/agents/llm/context-loader.ts:ContextDoc',
];

interface FallowReport {
  findings: { details: { path: string; export_name: string } }[];
}

/** The `path:Type` names fallow reports as unused in the project at `root`, with this repository's configuration. */
function unusedTypes(root: string): string[] {
  const run = Bun.spawnSync(
    [
      join(ROOT, 'node_modules', '.bin', 'fallow'),
      'dead-code',
      '--only-rules',
      'unused-type',
      '--root',
      root,
      '--config',
      join(ROOT, '.fallowrc.json'),
      '--format',
      'json',
      '--quiet',
    ],
    { cwd: root, stdout: 'pipe', stderr: 'pipe' },
  );
  // Throws when fallow did not run or gave no list, so that cannot pass.
  const report: FallowReport = JSON.parse(run.stdout.toString());
  return report.findings.map(({ details }) => `${details.path}:${details.export_name}`).sort();
}

describe('fallow dead-code --only-rules unused-type', () => {
  test('does not report the types used only inside their own module', () => {
    const reported = unusedTypes(ROOT);
    expect(reported.filter((type) => MODULE_PRIVATE_TYPES.includes(type))).toEqual([]);
  }, 120_000);

  // Regression test for #864: 297 exported types were reported although their
  // own file uses them, which hid the types that nothing uses.
  test('reports an exported type only when not even its own file uses it', () => {
    const project = mkdtempSync(join(tmpdir(), 'unused-type-fallow-'));
    try {
      // `main.ts` here is an entry file of .fallowrc.json, so fallow reads it as used code.
      const dir = join(project, 'packages', 'desktop', 'src');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(project, 'package.json'), '{ "name": "fixture", "type": "module" }');
      writeFileSync(
        join(dir, 'greeting.ts'),
        `export type UsedType = string;
export interface UsedInterface { name: UsedType }
export type DeadType = string;
export interface DeadInterface { name: string }
export function greet(person: UsedInterface) {
  return person.name;
}
`,
      );
      writeFileSync(
        join(dir, 'main.ts'),
        `import { greet } from './greeting';
console.log(greet({ name: 'Ada' }));
`,
      );
      expect(unusedTypes(project)).toEqual([
        'packages/desktop/src/greeting.ts:DeadInterface',
        'packages/desktop/src/greeting.ts:DeadType',
      ]);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  }, 120_000);
});
