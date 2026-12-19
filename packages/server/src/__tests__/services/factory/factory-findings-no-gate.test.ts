/**
 * No factory decision reads a finding (openspec project-orchestrator-tools,
 * D8, task 4.7): the findings store is reached only by the files that record,
 * show and dismiss findings, and by the issue tools that open one. A gate,
 * admission, the review, the merge gate, the merge and the run's state never
 * import it, so a run with open findings merges as it would without them.
 */
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

const SRC = join(import.meta.dir, '../../..');

/** The only files that may name the findings store. */
const ALLOWED = new Set([
  'services/factory/runs/factory-run-findings.ts',
  'services/factory/runs/index.ts',
  // Records a report, dismisses one: changes no run.
  'services/factory/engine/factory-finding-tools.ts',
  'services/factory/engine/index.ts',
  // The agent's run view shows them.
  'services/factory/engine/factory-agent-tools.ts',
  // The board's run detail shows them and dismisses one.
  'trpc/ports/factory-port-findings.ts',
  'services/data-message-handlers-factory.ts',
  // The issue tools open an issue from one.
  'services/agent-issues/agent-issues-live.ts',
  // The run wake names a new finding to a subscribed thread.
  'services/factory/engine/factory-run-wakes.ts',
]);

const STORE = /factoryRunFindings|createFindingsRepository|FindingsRepository|liveFindingTools/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === '__tests__' || name === 'node_modules') return [];
    if (statSync(path).isDirectory()) return files(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

describe('findings are read by no factory decision', () => {
  test('only the files that record, show, dismiss or open from findings name their store', () => {
    const readers = files(SRC)
      .filter((path) => STORE.test(readFileSync(path, 'utf8')))
      .map((path) => relative(SRC, path));
    expect(readers.filter((path) => !ALLOWED.has(path))).toEqual([]);
  });
});
