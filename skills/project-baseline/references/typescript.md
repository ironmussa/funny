# TypeScript / JavaScript

Read this when the project has a `package.json`. Last checked in December 2026 against funny (fallow 3.44, oxlint via `bun lint` on Bun 1.5.0-canary, react-doctor 0.9.23). Flags move between versions: confirm each one with `<tool> --help` and pin the version you tested as an exact dev dependency.

Run every tool through the project's package manager (`bunx`, `pnpm exec`, `npx`, or `./node_modules/.bin/<tool>`), so the pinned version runs, not whatever is on PATH.

## What goes in, and when

| Purpose                          | Tool                                                                                                  | When                                   |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Format                           | **oxfmt**, or `bun fmt` on Bun (`.oxfmtrc.json`)                                                      | proposed by default                    |
| Lint                             | **oxlint**, or `bun lint` on Bun (`oxlint.config.ts`), plus anti-slop, and `@shadcn/lint` with shadcn | proposed by default                    |
| Codebase health and architecture | **fallow** (`.fallowrc.json`)                                                                         | always                                 |
| React health                     | **React Doctor**                                                                                      | always when the project uses React     |
| Types                            | `tsc --noEmit` with a baseline                                                                        | always when there is a `tsconfig.json` |
| Tests                            | the project's runner, affected tests on pre-push                                                      | when there are tests                   |
| Vulnerabilities                  | the package manager's audit                                                                           | see `security.md`                      |

### Formatter and linter: propose oxlint and oxfmt, or `bun lint` and `bun fmt`

Propose the oxc tools in the plan as the default, with the reason: they are tens of times faster than ESLint and Prettier, so they fit in a pre-commit hook on any repository size, and oxlint already ships the ESLint, TypeScript, React, import, unicorn and jsx-a11y rules most configs use. They come in two packagings with the same engine and the same config files, and the plan names one:

| Project                              | Lint                                     | Format                         | Why                                      |
| ------------------------------------ | ---------------------------------------- | ------------------------------ | ---------------------------------------- |
| Uses Bun, and its Bun has `bun lint` | `bun lint` through `scripts/bun-lint.ts` | `bun fmt`                      | nothing to install; it is how funny runs |
| Anything else                        | `oxlint` (exact dev dependency)          | `oxfmt` (exact dev dependency) | works with every package manager         |

Check before choosing Bun's: run `bun lint --help` and `bun fmt --help`. In December 2026 both exist only in Bun canary (from 1.4.6; the latest stable release, 1.4.5, has neither). When they are canary-only, offer `bun lint` as an option with that trade-off stated (every contributor and CI need `bun upgrade --canary`) and default to the `oxlint` and `oxfmt` packages. Once a stable Bun has them, default to `bun lint` for Bun projects. Look up the current state with `gh api repos/oven-sh/bun/releases --jq '.[0].tag_name'` and the changelog.

For `bun lint`, copy `assets/bun-lint.ts` to `scripts/bun-lint.ts`, filling `__MIN_BUN__` (the first version you verified has `bun lint`) and `__BUN_UPGRADE__` (`bun upgrade --canary` or `bun upgrade`). Every caller (the `lint` package script, the hook, CI) goes through it: a Bun without the command reads `bun lint` as `bun run lint`, which loops when the `lint` script calls `bun lint`. Both `bun lint` and `bun fmt` take `--staged`; check whether `bun fmt --staged` re-stages the files before relying on it instead of lefthook's `stage_fixed`.

What the project already has:

- **No linter or formatter yet:** add the pair the table picks.
- **ESLint and/or Prettier (or Biome):** propose the switch as its own line in the plan, marked **change**, and ask. Do not switch silently and do not run both side by side. If the user says yes, port the config (`npx @oxlint/migrate` reads an ESLint flat config; check its `--help`), run both once on the whole project and compare the findings before removing the old tool. If a rule the project relies on has no oxlint equivalent, keep ESLint only for those rules, in its own script outside the main lint (funny does this for the type-aware `no-floating-promises` and `no-misused-promises`; check `oxlint --help` for type-aware linting first, it may cover them by now). If the user says no, wire the existing tools into the hooks instead.

ESLint plugins with no oxlint port often still work: oxlint loads them through `jsPlugins` (funny loads `eslint-plugin-zod` this way). Try that before keeping ESLint for a plugin.

#### Plugins to propose

- **anti-slop** (https://github.com/dmmulroy/anti-slop, MIT): rules against patterns typical of generated code, such as chained type assertions, `unknown` parameters and returns, and widening a value only to assert it back. Install it with the repository's own `install-anti-slop` skill, which vendors the rules into `tools/oxlint/anti-slop/`, and record the source commit in an `UPSTREAM.md` there. There is also an Effect rule set (`effect/index.ts`); register it only when the project depends on `effect`.
- **`@shadcn/lint`**, when the project uses shadcn/ui (a `components.json`): design-system rules such as no inline styles, no raw colors and no unknown classes.
- In React projects also turn on oxlint's `react` and `react-hooks` plugins with React Compiler's rules (`react/purity`, `react/refs`, `react/set-state-in-effect` and the rest); funny's `oxlint.config.ts` is a worked example.

Roll every new rule set in the same way: **start each rule at `warn`, report the count, and move a rule to `error` when the repository has no findings left for it.** Keep the two lists (`ERROR` and `WARN`) in the config so the next step is visible. A plugin that starts as `error` on an existing codebase blocks every commit, and gets turned off.

Rules to switch on in the oxlint config, beyond its defaults (look the exact names up with `oxlint --rules`):

- `no-console` and `no-debugger` as errors, with an `overrides` entry that turns `no-console` off for tests, scripts, CLI entry points and the logger module. This is the "no debug statements" check; there is no separate script.
- `max-lines` (about 500, skipping blank lines and comments) as a warning that becomes an error later: the file-size fitness function.
- `complexity` or `max-depth` only if the user wants them; fallow's health check already reports complexity on changed code.

Hooks: the formatter runs first with `stage_fixed: true` on `**/*.{ts,tsx,js,jsx,mjs,cjs,json,md}`; the linter runs in the `checks` group on `**/*.{ts,tsx,js,jsx,mjs,cjs}` with `{staged_files}`. CI runs `oxfmt --check .` and `oxlint .` on everything.

### fallow: the fitness functions

fallow (https://github.com/fallow-rs/fallow) is what replaces hand-written architecture scripts. One tool covers:

- unused files, exports, types and dependencies
- duplicated code
- complexity hotspots
- circular imports and import cycles between workspace packages
- architecture boundaries between zones, with presets `layered`, `hexagonal`, `feature-sliced` and `bulletproof`

Set it up the way its own `fallow-setup` skill does, and read that skill if it is installed (`.claude/skills/fallow-setup/` after the agent step):

1. `npx fallow recommend --format json --quiet` (read-only). Apply its `auto` decisions, tell the user its `default` ones, and ask about its `taste` ones in the plan.
2. Add `fallow` as an exact dev dependency.
3. `fallow agent install --dry-run --format json --quiet`, show the plan, then run it **with `--without hooks`**: lefthook already gates commits and pushes for every agent and every human, and a second gate in the agent harness only doubles the wait. It still writes the fallow skills, the MCP server and the `AGENTS.md` task map. Never run `fallow init --hooks` or `fallow hooks install --target git`: they write into `.git/hooks`, which lefthook owns.
4. Boundaries: if the code has a recognisable layout, propose the matching preset in the plan and ask. If it does not, leave boundaries out rather than invent zones; they can come with the first architecture ADR.
5. Run `fallow audit --quiet` once on the whole project and report the size of the backlog. The gate is "new findings only", so the backlog does not block anyone.

Hooks (templates `assets/git-hooks/fallow-audit.sh` and `assets/lefthook-pre-push/fallow-audit.sh`):

- pre-commit, in the `checks` group: `sh scripts/git-hooks/fallow-audit.sh --staged`, with `glob: '**/*.{ts,tsx,js,jsx,mjs,cjs,json}'`. It audits the staged diff.
- pre-push, right after `direct-push-guard`: the `fallow-audit.sh` script job with `use_stdin: true`. It audits the whole project against the base, which catches what a diff cannot, such as an export left without a use in another file.
- CI: a `fallow` job, `fallow audit --quiet --explain --base "$BASE_SHA"` with `fetch-depth: 0` (see `ci.md`). There a runtime error of fallow fails the job; in the hooks it only warns.

Only write a custom fitness script for a rule fallow cannot express, and give it a `--self-test` mode that proves it catches the case it exists for.

### React Doctor: required when the project uses React

Not optional: if `react` is a dependency of the root or of any workspace package, add React Doctor (`react-doctor`, exact dev dependency) and state it in the plan as **add**, not as a question.

- pre-commit, in the `checks` group, `glob` on the React package's source files:
  `react-doctor --staged --scope lines --project <react package dir> --yes --no-score --no-supply-chain --blocking error --no-color`
  `--scope lines` reports only issues on the changed lines, so what is already in a file never blocks a commit that touches it. Errors block; warnings do not. `--no-supply-chain` because the dependency check belongs to the vulnerability scan, and `--no-score` because it calls an external API.
- CI: `react-doctor --project <dir> --scope changed --base "$BASE_SHA" --yes --no-score --blocking error`.
- Confirm every flag with `react-doctor --help`: these come from 0.9.23.

### Types: tsc with a baseline

Copy `assets/typecheck-baseline.sh` to `scripts/typecheck-baseline.sh`, fill `__TSC__` and `__TSCONFIGS__` (every `tsconfig.json` that is a real project, not only extended), run it with `--refresh` and commit `.fitness/typecheck-baseline.txt`. It fails only on errors that are not in the baseline, which lets a project with existing errors turn type checking on today.

- pre-commit, in the `checks` group, `glob: '**/*.{ts,tsx}'`: `sh scripts/typecheck-baseline.sh`. If one run takes more than about ten seconds, pass only the tsconfigs the staged files belong to.
- CI: the same script.
- For a Cloudflare Worker, run `wrangler types` (or the project's equivalent) first.
- If the project has no type errors, the baseline is empty and the script is a plain `tsc` gate. Still use it: the day someone needs a temporary exception, the mechanism exists.

### Tests: affected on pre-push

Create `.lefthook/pre-push/affected-tests.sh` running only what the pushed commits can affect, after the fallow audit (`piped: true` stops at the first failure, so the fast checks go first):

- vitest: `vitest run --changed "$base"`
- jest: `jest --changedSince="$base"`
- bun test, or a monorepo: map the changed files to their workspace packages and run those packages' suites.

Read `$base` from stdin the same way `fallow-audit.sh` does. Leave an escape to run everything (for example `RUN_ALL_TESTS=1`). CI always runs the full suite.
