#!/usr/bin/env bun
/**
 * Finds the tests a module is missing: `fallow mutation` breaks the module in
 * small ways, and each change no test notices is a gap to look at.
 *
 *   bun run test:mutation                     every module of MODULES
 *   bun run test:mutation <file> [<file>…]    only these
 *
 * Each module runs against the tests that name one of its exports, in throwaway
 * worktrees at HEAD (commit first) where the other tests are deleted: about 100
 * times faster than against every test. So a gap listed here may be covered by a
 * test that reaches the module without naming it: look before writing one. Many
 * survivors are not gaps either (a cache, a log text, a change with no effect).
 * Reports go to `<tmp>/funny-mutation/<module>.json`.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** Small modules where a mistake loses work, access or a secret. */
const MODULES = [
  'packages/server/src/services/work-access.ts',
  'packages/server/src/services/data-ownership.ts',
  'packages/server/src/services/data-scope.ts',
  'packages/server/src/services/runner-scope.ts',
  'packages/server/src/services/thread-lineage.ts',
  'packages/server/src/services/project-secrets.ts',
  'packages/server/src/services/schedules.ts',
  'packages/server/src/services/secret-requests/service.ts',
  'packages/server/src/services/thread-messages/thread-message-service.ts',
  'packages/server/src/services/thread-messages/thread-message-store.ts',
  'packages/server/src/services/github-app/connections.ts',
  'packages/server/src/services/github-app/user-connection.ts',
  'packages/server/src/services/mcp-connections/store.ts',
  'packages/server/src/services/factory/admission/factory-admission.ts',
  'packages/server/src/services/factory/landing/factory-merge-queue.ts',
  'packages/server/src/services/factory/runs/factory-account-pauses.ts',
  'packages/server/src/services/factory/runs/factory-runs-model.ts',
  'packages/server/src/services/factory/test-guard/factory-change-kind.ts',
  'packages/server/src/services/factory/test-guard/factory-risk.ts',
  'packages/server/src/services/factory/test-guard/factory-test-weakening.ts',
  'packages/server/src/middleware/project-access.ts',
  'packages/server/src/middleware/sandbox-recovery.ts',
  'packages/server/src/middleware/thread-access.ts',
  'packages/server/src/lib/password-policy.ts',
  'packages/server/src/lib/stored-token.ts',
  'packages/runtime/src/services/agent-state.ts',
  'packages/runtime/src/services/sandbox-backup.ts',
  'packages/runtime/src/services/agent-startup/launch-plan.ts',
  'packages/core/src/agents/orchestrator.ts',
  'packages/core/src/agents/tool-approval.ts',
  'packages/core/src/github-api/rate-limit-gate.ts',
  'packages/core/src/ports/command-queues.ts',
  'packages/shared/src/bash-rule.ts',
  'packages/shared/src/thread-machine.ts',
  'packages/shared/src/tool-policy.ts',
  'packages/shared/src/worktree-cleanup.ts',
  'packages/client/src/data/threads/merge.ts',
  'packages/client/src/lib/patch-builder.ts',
  'packages/client/src/lib/render-items.ts',
  'packages/client/src/stores/thread-store-messages.ts',
];

const LANES = 4;
const REPO = resolve(import.meta.dir, '..');
const REPORTS = join(tmpdir(), 'funny-mutation');
const TEST_FILE = /\.(test|spec)\.tsx?$/;

interface Mutant {
  line: number;
  function?: string;
  change: { from: string; to: string };
  status: string;
}
interface Report {
  summary: { score: number | null; counts: Record<string, number> };
  mutants: Mutant[];
}

async function run(cmd: string[], cwd: string): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const code = await proc.exited;
  return { code, out: code === 0 ? out : out || err };
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { code, out } = await run(['git', ...args], cwd);
  if (code !== 0) throw new Error(`git ${args.join(' ')}: ${out}`);
  return out;
}

/** The tests of the checkout that name an export of `file`. */
function testsOf(root: string, file: string, tests: readonly string[]): Set<string> {
  const source = readFileSync(join(root, file), 'utf8');
  const names = [...source.matchAll(/^export (?:async )?(?:function|const|class) (\w{5,})/gm)].map(
    (match) => match[1],
  );
  const named = new RegExp(`\\b(?:${names.join('|')})\\b`);
  return new Set(tests.filter((test) => named.test(readFileSync(join(root, test), 'utf8'))));
}

const reportPath = (file: string) =>
  join(
    REPORTS,
    file
      .replace(/^packages\//, '')
      .replace(/\/src\//, '_')
      .replaceAll('/', '_') + '.json',
  );

function gapsOf(file: string, report: Report): string[] {
  const source = readFileSync(join(REPO, file), 'utf8').split('\n');
  const lines = report.mutants
    .filter(({ status }) => status === 'survived' || status === 'no_coverage')
    .sort((a, b) => a.line - b.line)
    .map(({ line, change, status }) => {
      const mark = status === 'survived' ? 'survived   ' : 'no coverage';
      return `  ${mark} ${line}: ${change.from} → ${change.to}   ${source[line - 1].trim().slice(0, 100)}`;
    });
  return [...new Set(lines)];
}

async function measure(root: string, head: string, file: string): Promise<string> {
  await git(root, 'checkout', '-q', '-f', '--detach', head);
  const tests = (await git(root, 'ls-files', 'packages', 'scripts'))
    .split('\n')
    .filter((path) => TEST_FILE.test(path));
  const kept = testsOf(root, file, tests);
  if (kept.size === 0) return `${file}: no test names it`;
  for (const test of tests) if (!kept.has(test)) rmSync(join(root, test));
  const args = ['--allow-dirty', '--retry-scope', 'covering', '--mutant-time-cap', '40s'];
  const limits = ['--concurrency', '3', '--time-budget', '6m', '--format', 'json'];
  const started = Date.now();
  const { out } = await run(
    ['node_modules/.bin/fallow', 'mutation', file, ...args, ...limits],
    root,
  );
  writeFileSync(reportPath(file), out);
  try {
    // SAFETY: fallow's own report format; a missing field fails below and is reported.
    const report = JSON.parse(out) as Report;
    const { score, counts } = report.summary;
    const percent = score === null ? '–' : `${(score * 100).toFixed(1)} %`;
    const seconds = Math.round((Date.now() - started) / 1000);
    const pending = counts.pending ? `, ${counts.pending} not run` : '';
    const head = `${file}: ${percent} (${kept.size} test files, ${seconds} s${pending})`;
    return [head, ...gapsOf(file, report)].join('\n');
  } catch {
    return `${file}: not measured: ${out.trim().split('\n').slice(-3).join(' ').slice(0, 400)}`;
  }
}

async function main(): Promise<void> {
  const files = process.argv.length > 2 ? process.argv.slice(2) : MODULES;
  mkdirSync(REPORTS, { recursive: true });
  const head = (await git(REPO, 'rev-parse', 'HEAD')).trim();
  const queue = [...files];
  const roots = Array.from({ length: Math.min(LANES, files.length) }, (_, lane) =>
    join(homedir(), '.cache', `funny-mutation-${process.pid}-${lane}`),
  );
  const removeAll = () => {
    for (const root of roots) {
      Bun.spawnSync(['git', 'worktree', 'remove', '--force', root], { cwd: REPO });
    }
  };
  process.on('SIGINT', () => (removeAll(), process.exit(130)));
  process.on('SIGTERM', () => (removeAll(), process.exit(143)));
  try {
    // One at a time: `git worktree add` locks the repository.
    for (const root of roots) await git(REPO, 'worktree', 'add', '-q', '--detach', root, head);
    await Promise.all(
      roots.map(async (root) => {
        const install = ['bun', 'install', '--frozen-lockfile', '--ignore-scripts'];
        const { code, out } = await run(install, root);
        if (code !== 0) throw new Error(`bun install: ${out}`);
        for (let file = queue.shift(); file; file = queue.shift()) {
          console.log(await measure(root, head, file));
        }
      }),
    );
  } finally {
    removeAll();
  }
  console.log(`\nReports: ${REPORTS}`);
}

await main();
