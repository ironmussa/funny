/**
 * @domain subdomain: Agent Checks
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Which command runs a check (`test`, `typecheck`, `lint`, `format`, `build`,
 * `verify`) in a working directory: the one its `.funny.json` declares
 * (`checks`), else one from its manifests: a project script for
 * the kind first (unless a scope or filter needs the tool itself), then a
 * known tool in the dependencies run with the lockfile's package manager, then
 * the language default (`pytest`, `cargo`, `go`). A test scope inside a
 * workspace package runs in that package with its tool (`test-scope.ts`).
 * funny's own runners
 * (`bun run test` → `scripts/run-tests.ts`, `bun run steps <task>`) write their
 * progress file themselves when given its path; every other plan is followed
 * by parsing its output.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { loadProjectConfig } from '@funny/core/ports';
import {
  CHECK_VALUE,
  classifyCheckCommand,
  declaredChecks,
  matchDeclaredCheck,
  scriptKind,
  type CheckCommand,
  type CheckKind,
  type CheckTool,
  type DeclaredCheck,
  type DeclaredChecks,
} from '@funny/shared/checks';
import { parseStoredJson } from '@funny/shared/json-validation';
import { err, ok, type Result } from 'neverthrow';
import { z } from 'zod';

import {
  bunTestCommand,
  declaredTestTool,
  importsBunTest,
  nodeTestScript,
  owningPackages,
  scopeFrom,
} from './test-scope.js';

export interface CheckRequest {
  kind: CheckKind;
  /** Files, directories, packages or test patterns. */
  scope?: string[];
  /** A test name. */
  filter?: string;
  /** An exact command; runs as given. */
  command?: string;
}

export interface CheckStep {
  /** Label in the widget and summary. */
  name: string;
  /** Shell command, run with `bash -c` in the plan's cwd. */
  command: string;
  /** `declared`: a command of `.funny.json` whose tool funny does not know. */
  tool: CheckTool | 'declared' | 'unknown';
  /**
   * The `node --test …` this step runs (its command, or its script's body), so
   * the runner can add its reporter next to the ones it names.
   */
  nodeTest?: string;
}

export interface CheckPlan {
  kind: CheckKind;
  cwd: string;
  /** `test` follows a test-progress run; the other kinds a task-progress run. */
  progress: 'test' | 'task';
  /** Test plans have one step; task plans run their steps in order. */
  steps: CheckStep[];
  /**
   * The command writes the progress file itself when this env var names it
   * (funny's own runners); otherwise the runner parses its output.
   */
  progressEnv?: 'FUNNY_TEST_PROGRESS' | 'FUNNY_TASK_PROGRESS';
  /** Added for vitest steps, so the runner can pass its reporter. */
  vitest?: boolean;
  /** Added for plain tsc steps, so the runner can ask for `--diagnostics` (files and lines checked). */
  tscDiagnostics?: boolean;
  /** An exact command funny knows nothing about: only what its output says can be reported. */
  unrecognised?: boolean;
  /** The command takes no place in the project's `checks` queue (`.funny.json` `queue: false`). */
  unqueued?: boolean;
  /** Names of the project secrets the command gets (`.funny.json` `secrets`). Never a value: the plan is written to disk. */
  secrets?: string[];
  /** Notes for the agent, e.g. a filter the tool cannot apply. */
  notes: string[];
}

export interface CheckPlanError {
  kind: 'not-detected' | 'mixed-packages';
  message: string;
}

type PackageManager = 'bun' | 'pnpm' | 'yarn' | 'npm';

const packageJsonSchema = z
  .object({
    scripts: z.record(z.string(), z.string()).optional(),
    dependencies: z.record(z.string(), z.string()).optional(),
    devDependencies: z.record(z.string(), z.string()).optional(),
  })
  .loose();

type PackageJson = z.infer<typeof packageJsonSchema>;

/** What a directory declares, read once per plan. */
interface Project {
  cwd: string;
  pkg: PackageJson | null;
  pm: PackageManager;
  deps: Set<string>;
  python: string | null;
  cargo: boolean;
  go: boolean;
  /** What its `.funny.json` declares; only read for the directory the check runs in. */
  declared: DeclaredChecks;
  /** What is wrong with that file, when it changes what runs. */
  configNotes: string[];
}

const LOCKFILES: [string, PackageManager][] = [
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['package-lock.json', 'npm'],
];

/** Parent levels searched for a lockfile (a workspace package's root). */
const LOCK_DEPTH = 4;

function readPackageJson(path: string): PackageJson | null {
  const raw = readText(path);
  if (raw === null) return null;
  const parsed = parseStoredJson(packageJsonSchema, raw, 'package.json');
  return parsed.ok ? parsed.value : null;
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function packageManager(cwd: string): PackageManager {
  let dir = cwd;
  for (let level = 0; level <= LOCK_DEPTH; level++) {
    for (const [file, pm] of LOCKFILES) if (existsSync(join(dir, file))) return pm;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return 'npm';
}

function readProject(cwd: string): Project {
  const pkg = readPackageJson(join(cwd, 'package.json'));
  const deps = new Set([
    ...Object.keys(pkg?.dependencies ?? {}),
    ...Object.keys(pkg?.devDependencies ?? {}),
  ]);
  const python = ['pyproject.toml', 'setup.cfg', 'pytest.ini', 'tox.ini']
    .flatMap((file) => {
      const text = readText(join(cwd, file));
      return text !== null ? [text] : [];
    })
    .join('\n');
  return {
    cwd,
    pkg,
    pm: pkg ? packageManager(cwd) : 'npm',
    deps,
    python: python || (existsSync(join(cwd, 'requirements.txt')) ? '' : null),
    cargo: existsSync(join(cwd, 'Cargo.toml')),
    go: existsSync(join(cwd, 'go.mod')),
    declared: {},
    configNotes: [],
  };
}

/** The checks declared in `cwd`'s own `.funny.json`, as its package.json scripts are read. */
function readDeclared(cwd: string): Pick<Project, 'declared' | 'configNotes'> {
  const { config, errors, warnings } = loadProjectConfig(cwd);
  const configNotes = errors.length
    ? [`.funny.json is ignored: ${errors.join('; ')}`]
    : warnings.filter((warning) => /^checks\b/.test(warning)).map((w) => `.funny.json: ${w}`);
  return { declared: declaredChecks(config), configNotes };
}

const quote = (arg: string) =>
  /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`;
const args = (list: (string | undefined | false)[]) =>
  list.flatMap((arg) => (arg ? [quote(arg)] : [])).join(' ');

/**
 * Files or directories the check runs on. A glob (`src/*.test.ts`) stays
 * unquoted so the shell expands it, as it would in the agent's own Bash call;
 * anything else unsafe is quoted like any argument.
 */
const pathArg = (arg: string) => (/^[\w@%+=:,./*?-]+$/.test(arg) ? arg : quote(arg));
const paths = (list: string[]) => list.map(pathArg).join(' ');

/** Parts joined by spaces, skipping empty ones (no scope, no filter). */
const spaced = (...parts: string[]) => parts.filter(Boolean).join(' ');

const runScript = (pm: PackageManager, script: string, extra: string[] = []) =>
  [pm === 'npm' ? 'npm run' : `${pm} run`, quote(script), extra.length ? `-- ${paths(extra)}` : '']
    .filter(Boolean)
    .join(' ');

/** How the package manager runs a dependency's binary. */
const BIN: Record<PackageManager, string> = {
  bun: 'bunx',
  pnpm: 'pnpm exec',
  yarn: 'yarn',
  npm: 'npx',
};

/** Script names tried for a kind, in order. */
const SCRIPT_NAMES: Record<CheckKind, string[]> = {
  test: ['test', 'test:unit', 'tests'],
  typecheck: ['typecheck', 'type-check', 'check-types', 'types', 'tsc'],
  lint: ['lint'],
  format: ['format', 'fmt'],
  build: ['build'],
  verify: ['verify', 'ci'],
};

function findScript(project: Project, kind: CheckKind): string | null {
  const scripts = project.pkg?.scripts ?? {};
  const named = SCRIPT_NAMES[kind].find((name) => scripts[name]);
  if (named) return named;
  return (
    Object.keys(scripts).find((name) => scriptKind(name) === kind && !name.includes(':')) ?? null
  );
}

/** funny's own runners, which write the progress file themselves. `body` is what runs. */
function selfReporting(kind: CheckKind, body: string): CheckPlan['progressEnv'] {
  if (kind === 'test' && /scripts\/run-tests\.ts/.test(body)) return 'FUNNY_TEST_PROGRESS';
  return undefined;
}

function plan(
  project: Project,
  kind: CheckKind,
  steps: CheckStep[],
  extra: Partial<CheckPlan> = {},
): CheckPlan {
  return {
    kind,
    cwd: project.cwd,
    progress: kind === 'test' ? 'test' : 'task',
    steps,
    notes: [],
    ...extra,
  };
}

/** `uv run ` when the project uses uv, `poetry run ` with poetry, else nothing. */
function pythonRunner(project: Project): string {
  if (existsSync(join(project.cwd, 'uv.lock'))) return 'uv run ';
  if (existsSync(join(project.cwd, 'poetry.lock'))) return 'poetry run ';
  return '';
}

/** A tool that can run a kind of check, when the project has it. */
interface Candidate {
  tool: CheckTool;
  has: (project: Project) => boolean;
  /** The command, from the project's runner prefix, scope (or `.`) and filter. */
  command: (run: {
    bin: string;
    py: string;
    scope: string[];
    targets: string[];
    filter?: string;
    /** The project's `test` script. */
    testScript?: string;
  }) => string;
}

const dep = (name: string) => (project: Project) => project.deps.has(name);
const pythonWith =
  (...names: string[]) =>
  (project: Project) =>
    project.python !== null &&
    names.some(
      (name) => project.python!.includes(name) || existsSync(join(project.cwd, `${name}.toml`)),
    );
const hasCargo = (project: Project) => project.cargo;
const hasGo = (project: Project) => project.go;
const named = (flag: string, filter?: string) => (filter ? [flag, filter] : []);

/** A package binary run on the scope (or `.`): `bunx eslint src`. */
const binOnTargets = (tool: CheckTool, pkg: string, command: string): Candidate => ({
  tool,
  has: dep(pkg),
  command: (r) => `${r.bin} ${command} ${paths(r.targets)}`,
});

/** A Python tool the project configures, run on the scope (or `.`). */
const pythonOnTargets = (tool: CheckTool, command: string): Candidate => ({
  tool,
  has: pythonWith(tool),
  command: (r) => `${r.py}${command} ${paths(r.targets)}`,
});

const fixed = (tool: CheckTool, has: Candidate['has'], command: string): Candidate => ({
  tool,
  has,
  command: () => command,
});

/** Tools per kind, in order of preference. */
const CANDIDATES: Partial<Record<CheckKind, Candidate[]>> = {
  test: [
    {
      tool: 'vitest',
      has: dep('vitest'),
      command: (r) => `${r.bin} vitest run ${spaced(paths(r.scope), args(named('-t', r.filter)))}`,
    },
    {
      tool: 'jest',
      has: dep('jest'),
      command: (r) => `${r.bin} jest ${spaced(paths(r.scope), args(named('-t', r.filter)))}`,
    },
    {
      tool: 'playwright',
      has: dep('@playwright/test'),
      command: (r) =>
        `${r.bin} playwright test ${spaced(paths(r.scope), args(named('--grep', r.filter)))}`,
    },
    {
      tool: 'bun-test',
      has: (project) => Boolean(project.pkg) && project.pm === 'bun',
      command: (r) =>
        spaced(bunTestCommand(r.testScript), paths(r.scope), args(named('-t', r.filter))),
    },
    {
      tool: 'node-test',
      // Nothing to install, so only a `test` script tells a project uses it.
      has: (project) => declaredTestTool(project.pkg?.scripts?.test) === 'node-test',
      command: (r) => {
        const { command, files } = nodeTestScript(r.testScript);
        return spaced(
          command,
          args(named('--test-name-pattern', r.filter)),
          r.scope.length ? paths(r.scope) : files.join(' '),
        );
      },
    },
    {
      tool: 'pytest',
      has: (project) => project.python !== null,
      command: (r) => `${r.py}pytest ${spaced(paths(r.scope), args(named('-k', r.filter)))}`,
    },
    {
      tool: 'cargo',
      has: hasCargo,
      command: (r) => `cargo test ${args([...r.scope.flatMap((s) => ['-p', s]), r.filter])}`,
    },
    {
      tool: 'go',
      has: hasGo,
      command: (r) =>
        `go test ${spaced(paths(r.scope.length ? r.scope : ['./...']), args(named('-run', r.filter)))}`,
    },
  ],
  typecheck: [
    {
      tool: 'tsc',
      has: (project) =>
        project.deps.has('typescript') && existsSync(join(project.cwd, 'tsconfig.json')),
      command: (r) => `${r.bin} tsc --noEmit ${r.scope[0] ? `-p ${quote(r.scope[0])}` : ''}`,
    },
    pythonOnTargets('mypy', 'mypy'),
    fixed('cargo', hasCargo, 'cargo check'),
    fixed('go', hasGo, 'go vet ./...'),
  ],
  lint: [
    { tool: 'oxlint', has: dep('oxlint'), command: (r) => `${r.bin} oxlint ${paths(r.scope)}` },
    binOnTargets('eslint', 'eslint', 'eslint'),
    binOnTargets('biome', '@biomejs/biome', 'biome lint'),
    pythonOnTargets('ruff', 'ruff check'),
    fixed('cargo', hasCargo, 'cargo clippy'),
    fixed('go', hasGo, 'go vet ./...'),
  ],
  format: [
    binOnTargets('oxfmt', 'oxfmt', 'oxfmt --write'),
    binOnTargets('prettier', 'prettier', 'prettier --write'),
    binOnTargets('biome', '@biomejs/biome', 'biome format --write'),
    pythonOnTargets('ruff', 'ruff format'),
    fixed('cargo', hasCargo, 'cargo fmt'),
    { tool: 'go', has: hasGo, command: (r) => `gofmt -l -w ${args(r.targets)}` },
  ],
  build: [fixed('cargo', hasCargo, 'cargo build'), fixed('go', hasGo, 'go build ./...')],
};

/**
 * The tool for `kind`: for tests, the one the scoped files or the `test` script
 * name; otherwise the first the project has.
 */
function candidateFor(project: Project, kind: CheckKind, scope: string[]): Candidate | undefined {
  const candidates = CANDIDATES[kind];
  if (kind === 'test') {
    const tool = importsBunTest(project.cwd, scope)
      ? 'bun-test'
      : declaredTestTool(project.pkg?.scripts?.test);
    const declared = candidates?.find((c) => c.tool === tool);
    if (declared) return declared;
  }
  return candidates?.find((c) => c.has(project));
}

/** The step field for a command that is only a `node --test`. */
function nodeTestOf(command: string): Pick<CheckStep, 'nodeTest'> {
  const check = classifyCheckCommand(command);
  return check?.tool === 'node-test' && check.plain ? { nodeTest: command } : {};
}

/** The project's tool for `kind`, as a step; null when none fits. */
function toolStep(
  project: Project,
  kind: CheckKind,
  scope: string[],
  filter?: string,
): CheckStep | null {
  const candidate = candidateFor(project, kind, scope);
  if (!candidate) return null;
  const run = {
    bin: BIN[project.pm],
    py: pythonRunner(project),
    scope,
    targets: scope.length ? scope : ['.'],
    filter,
    testScript: project.pkg?.scripts?.test,
  };
  const command = candidate.command(run).trim();
  return { name: candidate.tool, command, tool: candidate.tool, ...nodeTestOf(command) };
}

/** What the runner adds to a tool it runs directly: vitest's reporter, tsc's diagnostics. */
function toolExtra(tool: CheckStep['tool']): Partial<CheckPlan> {
  if (tool === 'vitest') return { vitest: true };
  if (tool === 'tsc') return { tscDiagnostics: true };
  return {};
}

/** A plan that runs one tool directly. */
function toolPlan(
  project: Project,
  kind: CheckKind,
  scope: string[],
  filter?: string,
): CheckPlan | null {
  const step = toolStep(project, kind, scope, filter);
  if (!step) return null;
  return plan(project, kind, [step], toolExtra(step.tool));
}

/** What was looked for, for the "nothing detected" error. */
function lookedFor(project: Project, kind: CheckKind): string {
  const manifests = [
    project.pkg && 'package.json',
    project.python !== null && 'pyproject.toml',
    project.cargo && 'Cargo.toml',
    project.go && 'go.mod',
  ].filter(Boolean);
  const found = manifests.length
    ? `found ${manifests.join(', ')}`
    : 'found no package.json, pyproject.toml, Cargo.toml or go.mod';
  return `No ${kind} command detected in ${project.cwd} (${found}; looked for a "${SCRIPT_NAMES[kind].join('" / "')}" script and a known ${kind} tool). Pass "command" to run one, or declare it in .funny.json: { "checks": { "${kind}": "<command>" } }.`;
}

const runCommand = (pm: PackageManager) => (pm === 'npm' ? 'npm run' : `${pm} run`);

/** A plan that runs the project's script for the kind. */
function scriptPlan(
  project: Project,
  kind: CheckKind,
  script: string,
  request: CheckRequest,
): CheckPlan {
  const scope = request.scope ?? [];
  const body = project.pkg?.scripts?.[script] ?? '';
  const progressEnv = selfReporting(kind, body);
  const inner = classifyCheckCommand(body);
  const extra: Partial<CheckPlan> = {};
  if (progressEnv) extra.progressEnv = progressEnv;
  else if (inner?.tool === 'vitest' && inner.plain) extra.vitest = true;
  if (request.filter)
    extra.notes = [
      `The "${script}" script cannot take a test-name filter; ignored "${request.filter}".`,
    ];
  return plan(
    project,
    kind,
    [
      {
        name: script,
        command: runScript(project.pm, script, scope),
        tool: 'script',
        ...nodeTestOf(body),
      },
    ],
    extra,
  );
}

/** funny's `bun run steps <task>`: the task's parts as steps, with their own progress. */
function stepsPlan(project: Project, kind: CheckKind, scope: string[]): CheckPlan | null {
  const stepsKinds: CheckKind[] = ['lint', 'typecheck', 'build', 'verify'];
  if (!project.pkg?.scripts?.steps || !stepsKinds.includes(kind) || scope.length) return null;
  return plan(
    project,
    kind,
    [{ name: kind, command: `${runCommand(project.pm)} steps ${kind}`, tool: 'script' }],
    {
      progressEnv: 'FUNNY_TASK_PROGRESS',
    },
  );
}

/** The packages of a test scope that declare a test tool of their own. */
function testPackages(project: Project, scope: string[]): (Project | null)[] {
  return owningPackages(project.cwd, scope).map((dir) => {
    const owner = dir ? readProject(dir) : null;
    return owner && declaredTestTool(owner.pkg?.scripts?.test) ? owner : null;
  });
}

/** A test scope inside one workspace package, run there with that package's tool. */
function packageTestPlan(project: Project, scope: string[], filter?: string): CheckPlan | null {
  const [owner, ...others] = testPackages(project, scope);
  if (!owner || others.length) return null;
  const step = toolStep(owner, 'test', scopeFrom(project.cwd, owner.cwd, scope), filter);
  if (!step) return null;
  const command = `cd ${quote(relative(project.cwd, owner.cwd))} && ${step.command}`;
  return plan(project, 'test', [{ ...step, command }], toolExtra(step.tool));
}

/**
 * Why a test scope cannot be one run: it spans packages, and one of them tests
 * with another tool than the one that would run at the root.
 */
function mixedPackages(project: Project, request: CheckRequest): string | null {
  const { kind, scope = [] } = request;
  if (kind !== 'test' && kind !== 'verify') return null;
  // One declared command runs the tests, whatever packages the scope names.
  if (project.declared[kind] || project.declared.test) return null;
  const owners = testPackages(project, scope);
  if (owners.length < 2) return null;
  const rootTool = toolStep(project, 'test', scope)?.tool;
  const other = owners.find(
    (owner) => owner && declaredTestTool(owner.pkg?.scripts?.test) !== rootTool,
  );
  if (!other) return null;
  const dirs = owners.map((owner) => (owner ? relative(project.cwd, owner.cwd) : '.'));
  return `The scope spans packages that run their own tests (${dirs.join(', ')}). Run the check once per package.`;
}

/** The step and extras of a command the project declares for `kind`. */
function declaredPlan(
  project: Project,
  kind: CheckKind,
  command: string,
  notes: string[] = [],
): CheckPlan {
  const check = classifyCheckCommand(command);
  const known = check?.kind === kind && check.plain ? check : null;
  const step: CheckStep = {
    name: kind,
    command,
    // A script's body may run anything: nothing is added to its command line.
    tool: known && known.tool !== 'script' ? known.tool : 'declared',
    ...(known && nodeTestOf(commandBody(project, command, known))),
  };
  const extra: Partial<CheckPlan> = { ...toolExtra(step.tool), notes };
  const progressEnv = selfReporting(kind, command);
  if (progressEnv) extra.progressEnv = progressEnv;
  const declared = project.declared[kind];
  if (declared?.queue === false) extra.unqueued = true;
  if (declared?.secrets) extra.secrets = declared.secrets;
  return plan(project, kind, [step], extra);
}

/** The declared command with the request's filter and scope where it says they go. */
function declaredRequestPlan(
  project: Project,
  { command, ...templates }: DeclaredCheck,
  request: CheckRequest,
): CheckPlan {
  const { kind, scope = [], filter } = request;
  const wanted = [
    { name: 'filter', template: templates.filter, value: filter ? quote(filter) : '' },
    { name: 'scope', template: templates.scope, value: paths(scope) },
  ].filter(({ value }) => value);
  const added = wanted.flatMap(({ template, value }) =>
    template ? [template.replace(CHECK_VALUE, () => value)] : [],
  );
  const notes = wanted.flatMap(({ name, template, value }) =>
    template
      ? []
      : [
          `The ${kind} command declared in .funny.json takes no ${name}; ignored ${value}. Pass "command" to run something narrower.`,
        ],
  );
  return declaredPlan(project, kind, spaced(command, ...added), notes);
}

/**
 * The plan for one kind, or null: the declared command; else a scope or filter needs the tool itself
 * (scripts cannot take them reliably); otherwise the project's own runner or
 * script, then the tool.
 */
function kindPlan(project: Project, request: CheckRequest): CheckPlan | null {
  const { kind, scope = [], filter } = request;
  const declared = project.declared[kind];
  if (declared) return declaredRequestPlan(project, declared, request);
  const narrowed = scope.length > 0 || Boolean(filter);
  const inPackage = kind === 'test' ? packageTestPlan(project, scope, filter) : null;
  if (inPackage) return inPackage;
  const direct = narrowed ? toolPlan(project, kind, scope, filter) : null;
  if (direct) return direct;
  const steps = stepsPlan(project, kind, scope);
  if (steps) return steps;
  const script = findScript(project, kind);
  if (script) return scriptPlan(project, kind, script, request);
  return toolPlan(project, kind, scope, filter);
}

/** `verify`: the declared command, else the project's own runner or script, else lint + typecheck + test in one task. */
function verifyPlan(project: Project, request: CheckRequest): CheckPlan | null {
  const declared = project.declared.verify;
  if (declared) return declaredRequestPlan(project, declared, request);
  const own = stepsPlan(project, 'verify', request.scope ?? []);
  if (own) return own;
  const script = findScript(project, 'verify');
  if (script) return scriptPlan(project, 'verify', script, request);
  const parts = (['lint', 'typecheck', 'test'] as const).flatMap((kind) => {
    const part = kindPlan(project, { ...request, kind });
    return part !== null ? [part] : [];
  });
  if (!parts.length) return null;
  return plan(
    project,
    'verify',
    parts.flatMap((part) => part.steps),
    {
      notes: parts.flatMap((part) => part.notes),
      vitest: parts.some((part) => part.vitest) ? true : undefined,
      tscDiagnostics: parts.some((part) => part.tscDiagnostics) ? true : undefined,
    },
  );
}

/** Package-manager flags that run a script in another package than the directory's. */
const OTHER_PACKAGE = /\s(--cwd|--filter|-F|-C|--dir|--prefix|-w|--workspace)\b/;

/** What an exact command runs: a package.json script's body (`cd web && npm test`), else itself. */
function commandBody(project: Project, command: string, check: CheckCommand): string {
  if (!check.script || OTHER_PACKAGE.test(command)) return command;
  const pkg = check.cwd
    ? readPackageJson(join(resolve(project.cwd, check.cwd), 'package.json'))
    : project.pkg;
  return pkg?.scripts?.[check.script] ?? command;
}

/** A plan for an exact command: instrumented when it is a recognised check. */
function commandPlan(project: Project, request: CheckRequest, command: string): CheckPlan {
  const declared = matchDeclaredCheck(command, project.declared, {
    prefer: request.kind,
    isHere: (dir) => resolve(project.cwd, dir) === resolve(project.cwd),
  });
  if (declared) return declaredPlan(project, declared.kind, command);
  const check = classifyCheckCommand(command);
  if (!check) {
    return plan(project, request.kind, [{ name: request.kind, command, tool: 'unknown' }], {
      unrecognised: true,
    });
  }
  const step: CheckStep = {
    name: check.script ?? check.tool,
    command,
    tool: check.tool,
    ...(check.plain && nodeTestOf(commandBody(project, command, check))),
  };
  return plan(project, check.kind, [step], check.plain ? toolExtra(check.tool) : {});
}

/** The plan for `request` in `cwd`, or why none was found. */
export function planCheck(cwd: string, request: CheckRequest): Result<CheckPlan, CheckPlanError> {
  const project: Project = { ...readProject(cwd), ...readDeclared(cwd) };
  if (request.command) return ok(commandPlan(project, request, request.command));
  const mixed = mixedPackages(project, request);
  if (mixed) return err({ kind: 'mixed-packages', message: mixed });
  const found =
    request.kind === 'verify' ? verifyPlan(project, request) : kindPlan(project, request);
  if (found) return ok({ ...found, notes: [...project.configNotes, ...found.notes] });
  const message = [lookedFor(project, request.kind), ...project.configNotes].join(' ');
  return err({ kind: 'not-detected', message });
}
