// Regression test for #729: five types used only inside their own module were
// exported, and `fallow dead-code` reported them as unused type exports.
//
// It runs the repository's fallow on the whole project, as
// no-runtime-typeof-scope.test.ts runs its linter, since only the import graph
// tells that an export has no consumer. Other unused types are not its concern:
// the fallow audit (git hooks and CI) stops new ones.
import { describe, expect, test } from 'bun:test';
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

describe('fallow dead-code --only-rules unused-type', () => {
  test('does not report the types used only inside their own module', () => {
    const run = Bun.spawnSync(
      [
        join(ROOT, 'node_modules', '.bin', 'fallow'),
        'dead-code',
        '--only-rules',
        'unused-type',
        '--format',
        'json',
        '--quiet',
      ],
      { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' },
    );
    // Throws when fallow did not run or gave no list, so that cannot pass.
    const report: FallowReport = JSON.parse(run.stdout.toString());
    const reported = report.findings.map(({ details }) => `${details.path}:${details.export_name}`);
    expect(reported.filter((type) => MODULE_PRIVATE_TYPES.includes(type))).toEqual([]);
  }, 120_000);
});
