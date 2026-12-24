import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { aggregateLineCoverage } from '../coverage-gate';

describe('aggregateLineCoverage', () => {
  test('reads the line column of the All files row', () => {
    const report = [
      '-----------|---------|---------|-------------------',
      'File       | % Funcs | % Lines | Uncovered Line #s',
      '-----------|---------|---------|-------------------',
      'All files  |   71.20 |   64.35 |',
      ' src/a.ts  |  100.00 |  100.00 |',
    ].join('\n');
    expect(aggregateLineCoverage(report)).toBe(64.35);
  });

  test('ignores ANSI colors', () => {
    expect(
      aggregateLineCoverage('\u001b[1mAll files\u001b[0m |  50.00 |  \u001b[33m42.10\u001b[0m |'),
    ).toBe(42.1);
  });

  test('is null without a summary row', () => {
    expect(aggregateLineCoverage('3 pass\n0 fail')).toBeNull();
  });
});

describe('server coverage gate', () => {
  test('writes the whole output of a failed run to a pipe', async () => {
    const bin = mkdtempSync(path.join(tmpdir(), 'coverage-gate-'));
    try {
      // Stands in for `bun test`: much more output than a pipe holds, then a failure.
      const fakeBun = path.join(bin, 'bun');
      writeFileSync(
        fakeBun,
        "#!/bin/sh\nhead -c 4000000 /dev/zero | tr '\\0' 'x'\necho\necho '(fail) the last test'\nexit 1\n",
      );
      chmodSync(fakeBun, 0o755);
      const script = path.resolve(
        import.meta.dir,
        '../../packages/server/scripts/coverage-gate.ts',
      );
      const gate = Bun.spawn([process.execPath, script], {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        stdout: 'pipe',
        stderr: 'ignore',
      });
      const [output, exitCode] = await Promise.all([new Response(gate.stdout).text(), gate.exited]);
      expect(exitCode).toBe(1);
      expect(output.length).toBeGreaterThan(4_000_000);
      expect(output).toEndWith('(fail) the last test\n');
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});
