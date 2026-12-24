import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

export interface Violation {
  file: string;
  line: number;
  occurrence: number;
  snippet: string;
  reason: string;
}

export interface BaselineCheckConfig {
  roots: string[];
  extensions?: Set<string>;
  baselinePath: string;
  shouldSkip?: (relPath: string) => boolean;
  checkFile: (absFile: string, root: string) => Violation[];
  headerComment: string;
  passMessage: (baseline: number, current: number) => string;
  failKind: string;
  refreshHint: string;
  fixAdvice: string;
}

const DEFAULT_EXTENSIONS = new Set(['.ts', '.tsx']);

function hasExtension(path: string, extensions: Set<string>): boolean {
  return extensions.has(path.slice(path.lastIndexOf('.')));
}

function walkDir(
  dir: string,
  extensions: Set<string>,
  shouldSkip: ((rel: string) => boolean) | undefined,
  root: string,
): string[] {
  const entries = readdirSync(dir).sort();
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry);
    if (shouldSkip) {
      const rel = relative(root, path).replaceAll('\\', '/');
      if (shouldSkip(rel)) continue;
    }
    const s = statSync(path);
    if (s.isDirectory()) {
      files.push(...walkDir(path, extensions, shouldSkip, root));
    } else if (hasExtension(path, extensions)) {
      files.push(path);
    }
  }
  return files;
}

function walkFiles(
  path: string,
  extensions: Set<string>,
  shouldSkip: ((rel: string) => boolean) | undefined,
  root: string,
): string[] {
  if (!existsSync(path)) return [];
  const stat = statSync(path);
  if (stat.isFile()) return hasExtension(path, extensions) ? [path] : [];
  return walkDir(path, extensions, shouldSkip, root);
}

export function normalizeSnippet(line: string): string {
  return line.trim().replace(/\s+/g, ' ');
}

export function violationKey(v: Violation): string {
  return `${v.file}\t#${v.occurrence}\t${v.snippet}\t${v.reason}`;
}

export class ViolationCollector {
  readonly violations: Violation[] = [];
  private readonly occurrenceCounts = new Map<string, number>();

  constructor(private readonly relFile: string) {}

  push(lineIndex: number, snippet: string, reason: string): void {
    const occurrenceKey = `${this.relFile}\t${snippet}\t${reason}`;
    const occurrence = (this.occurrenceCounts.get(occurrenceKey) ?? 0) + 1;
    this.occurrenceCounts.set(occurrenceKey, occurrence);
    this.violations.push({
      file: this.relFile,
      line: lineIndex + 1,
      occurrence,
      snippet,
      reason,
    });
  }
}

export function collectViolations(
  projectRoot: string,
  config: Pick<BaselineCheckConfig, 'roots' | 'extensions' | 'shouldSkip' | 'checkFile'>,
): Violation[] {
  const extensions = config.extensions ?? DEFAULT_EXTENSIONS;
  const files = config.roots.flatMap((dir) =>
    walkFiles(join(projectRoot, dir), extensions, config.shouldSkip, projectRoot),
  );
  return files.flatMap((file) => config.checkFile(file, projectRoot));
}

export function loadBaseline(baselinePath: string): Set<string> {
  if (!existsSync(baselinePath)) return new Set();
  return new Set(
    readFileSync(baselinePath, 'utf-8')
      .split('\n')
      .filter((line) => line.trim() && !line.startsWith('#')),
  );
}

export function writeBaseline(
  violations: Violation[],
  baselinePath: string,
  headerComment: string,
): void {
  mkdirSync(dirname(baselinePath), { recursive: true });
  const sorted = violations.map(violationKey).sort();
  const header =
    `${headerComment}\n` +
    '# Each line: <file>\\t<occurrence>\\t<normalized source line>\\t<reason>\n' +
    `# Last refreshed: ${new Date().toISOString()}\n` +
    `# Total violations: ${sorted.length}\n\n`;
  writeFileSync(baselinePath, header + sorted.join('\n') + (sorted.length > 0 ? '\n' : ''));
}

export function findNewViolations(violations: Violation[], baseline: Set<string>): Violation[] {
  return violations.filter((v) => !baseline.has(violationKey(v)));
}

export function writeTestFile(root: string, relPath: string, source: string): void {
  const absPath = join(root, relPath);
  mkdirSync(dirname(absPath), { recursive: true });
  writeFileSync(absPath, source.trimStart());
}

function runCheck(projectRoot: string, config: BaselineCheckConfig): number {
  const violations = collectViolations(projectRoot, config);

  if (process.argv.includes('--refresh')) {
    writeBaseline(violations, config.baselinePath, config.headerComment);
    console.log(
      `✓ ${config.failKind} baseline refreshed: ${violations.length} violation(s) frozen`,
    );
    console.log(`  ${config.baselinePath}`);
    return 0;
  }

  const baseline = loadBaseline(config.baselinePath);
  const newViolations = findNewViolations(violations, baseline);
  if (newViolations.length === 0) {
    console.log(config.passMessage(baseline.size, violations.length));
    return 0;
  }

  console.error(`\n✗ ${newViolations.length} new ${config.failKind.toLowerCase()}:\n`);
  for (const violation of newViolations) {
    console.error(`  ${violation.file}:${violation.line}`);
    console.error(`    ${violation.reason}`);
    console.error(`    ${violation.snippet}`);
  }
  console.error(`\n  ${config.fixAdvice}\n    ${config.refreshHint}\n`);
  return 1;
}

export function runMain(
  projectRoot: string,
  config: BaselineCheckConfig,
  selfTest: () => void,
): void {
  if (process.argv.includes('--self-test')) {
    selfTest();
    return;
  }
  const exitCode = runCheck(projectRoot, config);
  if (exitCode !== 0) process.exit(exitCode);
}
