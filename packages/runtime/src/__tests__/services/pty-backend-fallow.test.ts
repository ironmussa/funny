// Regression test for #785: `fallow dead-code` reported PTY backend members as
// unused, although pty-manager.ts calls them through the `PtyBackend` interface.
//
// It runs the repository's fallow with the repository's configuration, as
// unused-type-exports.test.ts of client-core does.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// packages/runtime/src/__tests__/services → the repository root.
const ROOT = join(import.meta.dir, '..', '..', '..', '..', '..');

interface FallowReport {
  findings: { details: { parent_name: string; member_name: string } }[];
}

/** The `Class.member` names fallow reports as unused in the project at `root`. */
function unusedMembers(root: string): string[] {
  const run = Bun.spawnSync(
    [
      join(ROOT, 'node_modules', '.bin', 'fallow'),
      'dead-code',
      '--only-rules',
      'unused-class-member',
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
  return report.findings
    .map(({ details }) => `${details.parent_name}.${details.member_name}`)
    .sort();
}

describe('fallow dead-code --only-rules unused-class-member', () => {
  let project: string;

  beforeAll(() => {
    project = mkdtempSync(join(tmpdir(), 'pty-backend-fallow-'));
    // An entry file of .fallowrc.json, so fallow reads it as used code.
    const dir = join(project, 'packages', 'desktop', 'src');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(project, 'package.json'), '{ "name": "fixture", "type": "module" }');
    // `signal` is optional, as in the real interface: fallow credits a required member itself.
    writeFileSync(join(dir, 'pty-backend.ts'), 'export interface PtyBackend { signal?(): void }\n');
    writeFileSync(
      join(dir, 'backends.ts'),
      `import type { PtyBackend } from './pty-backend';
export class Backend implements PtyBackend {
  signal() {}
  leftover() {}
}
export class Unrelated {
  signal() {}
}
`,
    );
    writeFileSync(
      join(dir, 'main.ts'),
      `import { Backend, Unrelated } from './backends';
console.log(new Backend(), new Unrelated());
`,
    );
  });

  afterAll(() => rmSync(project, { recursive: true, force: true }));

  test('does not report the PTY backend members called through the interface', () => {
    expect(unusedMembers(ROOT).filter((member) => /PtyBackend\./.test(member))).toEqual([]);
  }, 120_000);

  test('still reports any other member of a backend, and the same name elsewhere', () => {
    expect(unusedMembers(project)).toEqual(['Backend.leftover', 'Unrelated.signal']);
  }, 120_000);
});
