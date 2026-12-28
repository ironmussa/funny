// The check of `.funny/automations/accessibility.yaml`: what the accessibility rules of
// the linter report in the client, one line of JSON per file and rule.
//
//   bun scripts/accessibility.ts
//
// The rules are in `tools/oxlint/accessibility.json`, apart from `bun run lint`, which
// must not fail for what was already there. They read the code: contrast, the order of
// the focus and what a screen reader says need the page open.

const CONFIG = 'tools/oxlint/accessibility.json';
const CLIENT = 'packages/client/src';
const NOT_SHIPPED = /\/__tests__\/|\.(?:test|stories)\.tsx?$/;
const MAX_PLACES = 20;

/** A problem of the linter's JSON report. */
export interface Problem {
  /** `jsx-a11y(alt-text)` */
  code: string;
  message: string;
  filename: string;
  labels: { span: { line: number } }[];
}

/** The findings, the file with most problems first. */
export function accessibilityFindings(problems: readonly Problem[]): string[] {
  const shipped = problems.filter(({ filename }) => !NOT_SHIPPED.test(filename));
  const inFile = Map.groupBy(shipped, ({ filename }) => filename);
  return [...Map.groupBy(shipped, ({ code, filename }) => `${code} ${filename}`).values()]
    .flatMap((all) => {
      const [first] = all;
      if (!first) return [];
      const { code, filename: file, message } = first;
      const rule = /\((.+)\)$/.exec(code)?.[1] ?? code;
      const lines = all.flatMap(({ labels }) => labels[0]?.span.line ?? []).sort((a, b) => a - b);
      return { rule, file, message, lines, weight: inFile.get(file)?.length ?? 0 };
    })
    .sort(
      (a, b) => b.weight - a.weight || a.file.localeCompare(b.file) || a.rule.localeCompare(b.rule),
    )
    .map(({ rule, file, message, lines }) =>
      JSON.stringify({
        id: `accessibility:${rule}:${file}`,
        rule: message,
        lines: lines.slice(0, MAX_PLACES),
      }),
    );
}

if (import.meta.main) {
  const run = Bun.spawnSync(
    [process.execPath, 'scripts/bun-lint.ts', '-c', CONFIG, '--format', 'json', CLIENT],
    { stderr: 'pipe' },
  );
  // 1 is "it reports something".
  if (run.exitCode > 1) {
    throw new Error(`bun lint exited ${run.exitCode}: ${run.stderr.toString().trim()}`);
  }
  const report: { diagnostics: Problem[]; number_of_files: number; number_of_rules: number } =
    JSON.parse(run.stdout.toString());
  if (!report.number_of_files || !report.number_of_rules) {
    throw new Error('bun lint read no file, or applied no rule');
  }
  for (const finding of accessibilityFindings(report.diagnostics)) console.log(finding);
}
