// Runs Bun's built-in linter (`bun lint`, the oxlint engine) with the
// repository's flags. It reads the root oxlint config, including its JS plugins.
//
// Scripts, hooks and CI call this file instead of `bun lint` directly: a Bun
// without the lint command treats `bun lint` as `bun run lint`, and a root
// `lint` script that calls `bun lint` would then call itself forever.
//
//   bun scripts/bun-lint.ts .            every file
//   bun scripts/bun-lint.ts --fix .      apply safe fixes
//   bun scripts/bun-lint.ts a.ts b.tsx   only these files (the pre-commit hook)

/** First Bun with `bun lint`. */
const MIN_BUN = '__MIN_BUN__';

if (Bun.semver.order(Bun.version, MIN_BUN) < 0) {
  console.error(
    `bun lint needs Bun ${MIN_BUN} or newer, this is ${Bun.version}.\n` +
      'Install it with: __BUN_UPGRADE__',
  );
  process.exit(1);
}

const args = Bun.argv.slice(2);
// Piped (hooks, CI, agents), print one `file:line:col: rule: message` line per
// problem instead of code frames. A terminal keeps the pretty output.
const formatChosen = args.some((arg) => arg === '-f' || arg.startsWith('--format'));
const format = !formatChosen && !process.stdout.isTTY ? ['--format', 'agent'] : [];

const run = Bun.spawnSync(
  // --no-script: run the linter, not the package's `lint` script.
  // --disable-nested-config: one config (the root one) for every file.
  [process.execPath, 'lint', '--no-script', '--disable-nested-config', ...format, ...args],
  { stdio: ['inherit', 'inherit', 'inherit'] },
);
process.exit(run.exitCode ?? 1);
