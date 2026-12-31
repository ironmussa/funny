import { z } from 'zod';

import { CHECK_KINDS } from './checks/classify.js';
import { checkTemplateProblem, normalizeCheckEntry } from './checks/declared.js';
import { parseStoredJson, type JsonValue } from './json-validation.js';
import type {
  FunnyCheckEntry,
  FunnyPostCreateCommand,
  FunnyPostCreateEntry,
  FunnyProjectConfig,
} from './types/funny-config.js';

export const funnyPortGroupSchema = z.object({
  name: z.string().min(1).describe('Name of the group, e.g. "server".'),
  basePort: z
    .number()
    .int()
    .describe('First port tried; each worktree gets the next free one, avoiding its siblings.'),
  envVars: z
    .array(z.string())
    .describe(
      'Variables that hold the allocated port: in the environment of what runs in the worktree, and in every file of `envFiles`.',
    ),
});

export const funnyProcessConfigSchema = z.object({
  name: z.string().min(1),
  command: z.string().min(1),
  autoRestart: z.boolean().optional(),
  maxRestarts: z.number().int().positive().optional(),
  restartWindowSec: z.number().int().positive().optional(),
});

export const funnyAutomationConfigSchema = z.object({
  name: z.string().min(1),
  prompt: z.string().min(1),
  schedule: z.string().min(1).describe('Five-field cron expression.'),
  provider: z.string().optional(),
  model: z.string().optional(),
  permissionMode: z.string().optional(),
});

export const funnyPostCreateEntrySchema = z.union([
  z.string(),
  z.object({
    cmd: z.string(),
    queue: z.string().optional().describe('Queue it waits in; default `setup`.'),
  }),
]);

/**
 * The ranges of `.funny.json` `setup` (openspec worktree-setup-queue). A value
 * outside its range falls back to its default (`resolveSetupSettings`).
 */
export const SETUP_RANGES = {
  concurrency: { min: 1, max: 16, default: 2 },
  timeoutMs: { min: 10_000, max: 1_800_000, default: 120_000 },
  retries: { min: 0, max: 3, default: 1 },
  queueLimit: { min: 1, max: 16 },
} as const;

/**
 * Lenient: any number is accepted here and `resolveSetupSettings` falls back
 * to the default for one out of range, so a bad value never discards the file.
 */
export const funnySetupConfigSchema = z.object({
  concurrency: z
    .number()
    .optional()
    .describe('Commands of the `setup` queue run at once per project (1-16, default 2).'),
  timeoutMs: z
    .number()
    .optional()
    .describe('How long one `postCreate` command may run, in ms (10000-1800000, default 120000).'),
  retries: z
    .number()
    .optional()
    .describe('How many more times a failed `postCreate` command runs (0-3, default 1).'),
  queues: z
    .record(z.string(), z.number())
    .optional()
    .describe('Limits of named queues (1-16); `checks` defaults to 2, any other to 1.'),
});

/**
 * Lenient: a malformed `worktree` key reads as absent (a full checkout) instead
 * of discarding the rest of the file.
 */
export const funnyWorktreeConfigSchema = z
  .object({
    exclude: z
      .array(z.string())
      .optional()
      .describe(
        'Tracked paths left out of every new worktree (gitignore syntax, relative to the root). They stay in every commit.',
      ),
  })
  .passthrough()
  .optional()
  .catch(undefined);

const checkEntry = (what: string) =>
  z
    .union([
      z.string(),
      z.object({
        command: z.string(),
        scope: z
          .string()
          .optional()
          .describe(
            'Added after the command when the run is limited to some paths; `{}` is where they go, quoted by funny, e.g. "-- {}".',
          ),
        filter: z
          .string()
          .optional()
          .describe(
            'Added after the command (before `scope`) when the run is limited to a test name; `{}` is the name, quoted by funny, e.g. "--filter {}".',
          ),
        queue: z
          .boolean()
          .optional()
          .describe(
            'Whether the run waits for a place in the `checks` queue (default true). Use false only for a command that runs on another machine or limits itself.',
          ),
        secrets: z
          .array(z.string())
          .optional()
          .describe(
            'Names of the project secrets (Project settings > Secrets) the command gets as environment variables. Names only, never values.',
          ),
      }),
    ])
    .optional()
    .catch(undefined)
    .describe(`${what} A string takes no scope and no filter.`);

/**
 * Lenient: a malformed entry reads as absent (funny detects the command)
 * instead of discarding the rest of the file.
 */
const funnyChecksConfigSchema = z
  .object({
    test: checkEntry('Runs the tests, with FUNNY_TEST_EVENTS=1 in its environment.'),
    typecheck: checkEntry('Checks the types.'),
    lint: checkEntry('Runs the linter.'),
    format: checkEntry('Rewrites the files in the project format.'),
    build: checkEntry('Builds the project.'),
    verify: checkEntry('Runs everything to pass before pushing.'),
  })
  .passthrough()
  .optional()
  .catch(undefined);

export const funnyProjectConfigSchema = z
  .object({
    $schema: z.string().optional().describe('JSON Schema of this file, for editors.'),
    envFiles: z
      .array(z.string())
      .optional()
      .describe(
        '.env files copied from the main checkout into every new worktree, with the `portGroups` variables replaced.',
      ),
    portGroups: z
      .array(funnyPortGroupSchema)
      .optional()
      .describe('One group per thing that listens: each worktree gets its own port per group.'),
    postCreate: z
      .array(funnyPostCreateEntrySchema)
      .optional()
      .describe(
        'Commands run in order in every new worktree. A string waits in the `setup` queue; an object names its queue.',
      ),
    setup: funnySetupConfigSchema.optional().describe('Limits of the setup queues.'),
    checks: funnyChecksConfigSchema.describe(
      'The command `funny_run_checks` runs for each kind of check, instead of the one it detects. Read from the checkout the check runs in.',
    ),
    processes: z
      .array(funnyProcessConfigSchema)
      .optional()
      .describe('Long-running processes started with the project.'),
    automations: z
      .array(funnyAutomationConfigSchema)
      .optional()
      .describe('Scheduled agent runs, synced when the project loads.'),
    checkpointExclude: z
      .array(z.string())
      .optional()
      .describe('Extra gitignore patterns kept out of rewind checkpoints and undo snapshots.'),
    worktree: funnyWorktreeConfigSchema.describe('How new worktrees are checked out.'),
  })
  .passthrough();

export type ValidatedFunnyProjectConfig = z.infer<typeof funnyProjectConfigSchema>;

// Compile-time only: fails to type-check if the schema drifts from the contract.
// SAFETY: the empty object is never read; the expression exists only for its `satisfies` check.
void ({} as ValidatedFunnyProjectConfig satisfies FunnyProjectConfig);

/** A `postCreate` entry in one shape: `{ cmd, queue? }`. */
const normalizedPostCreateEntry = z.union([
  z.string().transform((cmd): FunnyPostCreateCommand => ({ cmd })),
  z.object({ cmd: z.string(), queue: z.string().optional() }),
]);

/** A `postCreate` entry as `{ cmd, queue? }`, whichever form it was written in. */
export function normalizePostCreateEntry(entry: FunnyPostCreateEntry): FunnyPostCreateCommand {
  return normalizedPostCreateEntry.parse(entry);
}

/** The command text of a `postCreate` entry. */
export function postCreateEntryCommand(entry: FunnyPostCreateEntry): string {
  return normalizePostCreateEntry(entry).cmd;
}

/** The queue a `postCreate` entry names, or undefined for the default `setup` queue. */
export function postCreateEntryQueue(entry: FunnyPostCreateEntry): string | undefined {
  return normalizePostCreateEntry(entry).queue;
}

/** `entry` with its command text replaced, keeping the queue it names. */
export function withPostCreateCommand(
  entry: FunnyPostCreateEntry,
  cmd: string,
): FunnyPostCreateEntry {
  const queue = postCreateEntryQueue(entry);
  return queue ? { cmd, queue } : cmd;
}

/** The sparse-checkout patterns of `worktree.exclude`, and the entries left out. */
export interface SparseExcludePatterns {
  /** Lines for `git sparse-checkout set --no-cone --stdin`; empty for a full checkout. */
  patterns: string[];
  /** Entries that were not valid, as written. */
  ignored: string[];
}

/** Why an exclude entry cannot be used, or null when it can. */
function invalidExcludeEntry(entry: string): string | null {
  if (/[\r\n]/.test(entry)) return 'line break';
  const trimmed = entry.trim();
  if (!trimmed) return 'empty';
  if (trimmed.startsWith('-') || trimmed.startsWith('!')) return 'leading - or !';
  if (trimmed.startsWith('//') || trimmed.startsWith('\\') || /^[A-Za-z]:/.test(trimmed)) {
    return 'absolute';
  }
  if (trimmed.split(/[\\/]/).some((segment) => segment === '..')) return '..';
  if (trimmed.replace(/^\/+/, '') === '' || /^\/*\*+\/*$/.test(trimmed)) return 'whole tree';
  return null;
}

/**
 * The sparse-checkout patterns for a config's `worktree.exclude`
 * (openspec worktree-sparse-checkout): `/*` plus one `!/<entry>` per valid
 * entry, each anchored at the repository root. Invalid entries (empty, absolute,
 * a `..` segment, a leading `-` or `!`, a line break, the whole tree) are
 * returned in `ignored`. No valid entry gives no pattern: a full checkout.
 */
export function sparseExcludePatterns(
  config: Pick<FunnyProjectConfig, 'worktree'> | null | undefined,
): SparseExcludePatterns {
  const entries = config?.worktree?.exclude ?? [];
  const ignored: string[] = [];
  const excluded: string[] = [];
  for (const entry of entries) {
    if (invalidExcludeEntry(entry) !== null) {
      ignored.push(entry);
      continue;
    }
    const path = entry.trim().replace(/^\/+/, '');
    const line = `!/${path}`;
    if (!excluded.includes(line)) excluded.push(line);
  }
  return { patterns: excluded.length > 0 ? ['/*', ...excluded] : [], ignored };
}

/** What funny makes of a `.funny.json`: `checkFunnyProjectConfig`. */
export interface FunnyConfigCheck {
  /** The config funny uses; null when it ignores the whole file. */
  config: FunnyProjectConfig | null;
  /** Why funny ignores the whole file. */
  errors: string[];
  /** Parts funny ignores or falls back on; the rest of the file is used. */
  warnings: string[];
}

const KNOWN_KEYS = Object.keys(funnyProjectConfigSchema.shape);

function issuePath(path: readonly PropertyKey[]): string {
  if (path.length === 0) return '(root)';
  return path
    .map((part, i) =>
      Number.isInteger(part) ? `[${String(part)}]` : `${i ? '.' : ''}${String(part)}`,
    )
    .join('');
}

function issueMessage(issue: z.core.$ZodIssue): string {
  if (issue.code === 'invalid_union') return 'does not match any accepted shape';
  return issue.message;
}

function unknownKeyWarning(key: string): string {
  const near = KNOWN_KEYS.find((known) => known.toLowerCase() === key.toLowerCase());
  return near
    ? `unknown key "${key}" is ignored; did you mean "${near}"?`
    : `unknown key "${key}" is ignored`;
}

function setupWarnings(setup: FunnyProjectConfig['setup']): string[] {
  const warnings: string[] = [];
  const check = (label: string, value: number | undefined, range: { min: number; max: number }) => {
    if (value === undefined) return;
    if (!Number.isInteger(value) || value < range.min || value > range.max) {
      warnings.push(
        `${label} = ${value} is outside ${range.min}-${range.max}: the default is used`,
      );
    }
  };
  check('setup.concurrency', setup?.concurrency, SETUP_RANGES.concurrency);
  check('setup.timeoutMs', setup?.timeoutMs, SETUP_RANGES.timeoutMs);
  check('setup.retries', setup?.retries, SETUP_RANGES.retries);
  for (const [name, limit] of Object.entries(setup?.queues ?? {})) {
    if (!name.trim()) warnings.push('setup.queues has a blank queue name: it is ignored');
    else check(`setup.queues.${name}`, limit, SETUP_RANGES.queueLimit);
  }
  return warnings;
}

function checkEntryWarnings(kind: string, entry: FunnyCheckEntry): string[] {
  const { command, ...templates } = normalizeCheckEntry(entry);
  if (!command.trim()) return [`checks.${kind} is blank: it is ignored`];
  return (['scope', 'filter'] as const).flatMap((field) => {
    const template = templates[field];
    const problem = template === undefined ? null : checkTemplateProblem(template);
    return problem ? [`checks.${kind}.${field} ${problem}: it is ignored`] : [];
  });
}

function checksWarnings(
  raw: JsonValue | undefined,
  checks: FunnyProjectConfig['checks'],
): string[] {
  if (raw === undefined) return [];
  if (!checks) return ['checks is malformed: it is ignored'];
  const kinds = new Map(CHECK_KINDS.map((kind) => [String(kind), checks[kind]]));
  return Object.keys(checks).flatMap((key) => {
    if (!kinds.has(key)) {
      return [`checks.${key} is not a kind of check (${CHECK_KINDS.join(', ')}): it is ignored`];
    }
    const entry = kinds.get(key);
    return entry === undefined
      ? [`checks.${key} is malformed: it is ignored`]
      : checkEntryWarnings(key, entry);
  });
}

/** A `.funny.json` as JSON, before its keys are checked. */
const rawConfigSchema = z.record(z.string(), z.json());
type RawConfig = z.infer<typeof rawConfigSchema>;

function configWarnings(rawObject: RawConfig, config: ValidatedFunnyProjectConfig): string[] {
  const warnings = Object.keys(rawObject)
    .filter((key) => !KNOWN_KEYS.includes(key))
    .map(unknownKeyWarning);
  if (rawObject.worktree !== undefined && config.worktree === undefined) {
    warnings.push('worktree is malformed: it is ignored and worktrees are full checkouts');
  }
  for (const entry of sparseExcludePatterns(config).ignored) {
    warnings.push(`worktree.exclude entry ${JSON.stringify(entry)} is not valid: it is ignored`);
  }
  warnings.push(...setupWarnings(config.setup), ...checksWarnings(rawObject.checks, config.checks));
  (config.postCreate ?? []).forEach((entry, i) => {
    if (!postCreateEntryCommand(entry).trim()) {
      warnings.push(`postCreate[${i}] is blank: it is skipped`);
    }
  });
  return warnings;
}

/**
 * Checks a `.funny.json` the way funny reads it: an error makes funny ignore
 * the WHOLE file (bad JSON, a wrong type in a strict key), a warning names a
 * part it ignores or replaces with a default. Pure and browser-safe: the
 * runner's setup, the settings UI and `scripts/check-funny-config.ts` use it.
 */
export function checkFunnyProjectConfig(raw: string): FunnyConfigCheck {
  const json = parseStoredJson(rawConfigSchema, raw, '.funny.json');
  if (!json.ok) {
    const errors =
      json.issues.length > 0
        ? json.issues.map(({ path, message }) => `${path}: ${message}`)
        : [json.error.replace(/^\.funny\.json: /, '')];
    return { config: null, errors, warnings: [] };
  }
  const parsed = funnyProjectConfigSchema.safeParse(json.value);
  if (!parsed.success) {
    const errors = parsed.error.issues.map(
      (issue) => `${issuePath(issue.path)}: ${issueMessage(issue)}`,
    );
    return { config: null, errors, warnings: [] };
  }
  return { config: parsed.data, errors: [], warnings: configWarnings(json.value, parsed.data) };
}

/** Where the published JSON Schema of `.funny.json` is served (`"$schema"`). */
export const FUNNY_CONFIG_SCHEMA_URL =
  'https://raw.githubusercontent.com/ironmussa/funny/master/packages/shared/funny.schema.json';

/**
 * The JSON Schema of `.funny.json`, generated from `funnyProjectConfigSchema`
 * into `packages/shared/funny.schema.json` (`scripts/generate-funny-config-schema.ts`).
 * It describes the input editors check; `checkFunnyProjectConfig` stays the
 * judge of what funny does with a file.
 */
export function funnyConfigJsonSchema() {
  return {
    ...z.toJSONSchema(funnyProjectConfigSchema, {
      io: 'input',
      target: 'draft-07',
      unrepresentable: 'any',
    }),
    $id: FUNNY_CONFIG_SCHEMA_URL,
    title: '.funny.json',
    description: 'How funny prepares the git worktree of each agent thread of this project.',
  };
}
