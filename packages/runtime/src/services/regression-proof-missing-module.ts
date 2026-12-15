/**
 * Reading "module not found" out of a test run's output, for the regression
 * proof: which module a test file could not load, and whether it is a file the
 * pull request adds. Pure: no git, no filesystem (the caller says which files
 * exist on the base).
 *
 * A form this module does not know, or a module it cannot place, is never
 * reported as a new module: the proof then stays inconclusive.
 */

import { posix } from 'node:path';

/** One "module not found" of a test run: what was imported, and from which file. */
export interface MissingModuleReport {
  specifier: string;
  importer?: string;
}

/** What a base run's failure is judged against. */
export interface BaseFailureContext {
  /** Every file the pull request changes, relative to the repository root. */
  changedFiles: string[];
  /** The directory the rule's command ran in, relative to the repository root. */
  cwd?: string;
  /** The base checkout's path as the runner may print it (as given, and resolved). */
  checkoutPaths: string[];
  /** Whether a changed file exists in the base checkout. */
  existsOnBase: (file: string) => boolean;
}

const QUOTED = `(?:'([^'\\n]+)'|"([^"\\n]+)")`;
const IMPORTER = `(?:'([^'\\n]+)'|"([^"\\n]+)"|(\\S+))`;

/**
 * The forms runners print:
 * - vitest, Node: `Cannot find module 'X' imported from Y`
 * - bun test, jest: `Cannot find module 'X' from 'Y'`
 * - Node (ESM): `Cannot find module '/abs/path'` (no importer)
 * - vite transform: `Failed to resolve import "X" from "Y"`
 */
const REPORT_FORMS = [
  `Cannot find (?:module|package) ${QUOTED}(?:(?: imported)? from ${IMPORTER})?`,
  `Failed to resolve import ${QUOTED} from ${IMPORTER}`,
];

/** The error code Node and vitest print beside a report: the same error, not another one. */
const REPORT_CODE = /ERR_MODULE_NOT_FOUND/g;

function reportPattern(): RegExp {
  return new RegExp(REPORT_FORMS.join('|'), 'g');
}

/** Each distinct missing-module report of `output`, in order. */
export function missingModuleReports(output: string): MissingModuleReport[] {
  const reports = new Map<string, MissingModuleReport>();
  for (const match of output.matchAll(reportPattern())) {
    // Each form has five groups: the specifier (2 quotes), the importer (2 quotes, bare).
    const groups = match.slice(1);
    const offset = groups[0] !== undefined || groups[1] !== undefined ? 0 : 5;
    const specifier = groups[offset] ?? groups[offset + 1];
    if (!specifier) continue;
    const quoted = groups[offset + 2] ?? groups[offset + 3];
    // A bare importer ends the sentence: drop the punctuation after it.
    const importer = quoted ?? groups[offset + 4]?.replace(/[.,;:)]+$/, '');
    const report = importer ? { specifier, importer } : { specifier };
    reports.set(`${specifier}\n${importer ?? ''}`, report);
  }
  return [...reports.values()];
}

/** `output` without its missing-module reports, to see what other error is left. */
export function withoutMissingModuleReports(output: string): string {
  return output.replace(reportPattern(), '').replace(REPORT_CODE, '');
}

const MODULE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.json'];
/** `./x.js` in TypeScript names `x.ts`: these extensions of a specifier are not compared. */
const COMPILED_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs'];
const ALIAS_PREFIXES = ['@/', '~/'];

function slashes(path: string): string {
  return path.replace(/^file:\/\//, '').replace(/\\/g, '/');
}

function withoutExtension(path: string, extensions: string[]): string | null {
  const extension = extensions.find((ext) => path.endsWith(ext));
  return extension ? path.slice(0, -extension.length) : null;
}

/** The names a changed file can be imported by: itself, without its extension, its directory. */
function importNames(file: string): string[] {
  const bare = withoutExtension(file, MODULE_EXTENSIONS);
  if (bare === null) return [file];
  return bare.endsWith('/index') ? [file, bare, bare.slice(0, -'/index'.length)] : [file, bare];
}

/** A path inside one of the checkout's roots, relative to it; null when it is outside. */
function insideCheckout(path: string, roots: string[]): string | null {
  for (const root of roots) {
    const prefix = `${slashes(root).replace(/\/+$/, '')}/`;
    if (path.startsWith(prefix)) return path.slice(prefix.length);
  }
  return null;
}

/** The repository paths the importer may be: relative ones are tried from the root and the `cwd`. */
function importerPaths(importer: string, context: BaseFailureContext): string[] {
  const path = slashes(importer);
  if (posix.isAbsolute(path) || /^[A-Za-z]:\//.test(path)) {
    const inside = insideCheckout(path, context.checkoutPaths);
    return inside === null ? [] : [inside];
  }
  const fromRoot = posix.normalize(path);
  const fromCwd = context.cwd ? posix.normalize(posix.join(context.cwd, path)) : fromRoot;
  // The importer is a file copied onto the base, so it is a changed file.
  return [...new Set([fromCwd, fromRoot])].filter((p) => context.changedFiles.includes(p));
}

/** The repository paths `report` names; empty when it cannot be placed (a package name). */
function modulePaths(report: MissingModuleReport, context: BaseFailureContext): string[] {
  const specifier = slashes(report.specifier);
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    if (!report.importer) return [];
    return importerPaths(report.importer, context)
      .map((importer) => posix.normalize(posix.join(posix.dirname(importer), specifier)))
      .filter((path) => !path.startsWith('../'));
  }
  if (posix.isAbsolute(specifier) || /^[A-Za-z]:\//.test(specifier)) {
    const inside = insideCheckout(specifier, context.checkoutPaths);
    return inside === null ? [] : [inside];
  }
  return [];
}

/** Whether the changed `file` can be imported as `path` (or, for an alias, as a path ending in it). */
function namesFile(path: string, file: string, suffix: boolean): boolean {
  const wanted = [path, withoutExtension(path, COMPILED_EXTENSIONS)].filter(
    (name): name is string => name !== null,
  );
  return importNames(file).some((name) =>
    wanted.some((want) => name === want || (suffix && name.endsWith(`/${want}`))),
  );
}

/**
 * The changed files `report` names: by a relative or absolute path, or through
 * an `@/` / `~/` alias whose rest ends a changed file's path. A package name
 * names none.
 */
export function changedFilesNamedBy(
  report: MissingModuleReport,
  context: BaseFailureContext,
): string[] {
  const alias = ALIAS_PREFIXES.find((prefix) => report.specifier.startsWith(prefix));
  if (alias) {
    const rest = slashes(report.specifier.slice(alias.length));
    return rest ? context.changedFiles.filter((file) => namesFile(rest, file, true)) : [];
  }
  const paths = modulePaths(report, context);
  return context.changedFiles.filter((file) => paths.some((path) => namesFile(path, file, false)));
}

/** Whether `report` is a module the pull request adds: a changed file the base does not have. */
export function isMissingNewModule(
  report: MissingModuleReport,
  context: BaseFailureContext,
): boolean {
  return changedFilesNamedBy(report, context).some((file) => !context.existsOnBase(file));
}
