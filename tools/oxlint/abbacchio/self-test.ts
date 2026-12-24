#!/usr/bin/env bun
/**
 * Checks the rules with the linter itself, over small snippets:
 *
 *   bun self-test.ts                 # with `bun lint`
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

type Case = [rule: string, valid: string[], invalid: string[]];

const CASES: Case[] = [
  [
    'metric-needs-unit',
    [
      `metric('jobs', 1, { unit: '{job}' });`,
      `client.addMetric({ name: 'jobs', type: 'sum', value: 1, unit: '1' });`,
      `metric('jobs', 1, options);`,
      `metric('jobs', 1, { ...options });`,
    ],
    [
      `metric('jobs', 1);`,
      `metric('jobs', 1, { type: 'gauge' });`,
      `client.addHistogram({ name: 'took', value: 3 });`,
    ],
  ],
  [
    'no-unbounded-metric-attribute',
    [
      `metric('http', 1, { unit: '1', attributes: { route: '/orders/:id', status: 200 } });`,
      `startSpan('save', { attributes: { orderId: 7 } });`,
      `metric('http', 1, { unit: '1', attributes: { path: routeOf(url) } });`,
      `metric('http', 1, { unit: '1', attributes: { path: '/orders/:id' } });`,
      `metric('grid', 1, { unit: '1', attributes: { valid: true, forms: 'a' } });`,
    ],
    [
      `metric('http', 1, { unit: '1', attributes: { userId: 'u' } });`,
      `metric('http', 1, { unit: '1', attributes: { 'thread.id': 'u' } });`,
      `metric('http', 1, { unit: '1', attributes: { path } });`,
      `recordHistogram('http', 1, { unit: 'ms', attributes: { script_ms: 412 } });`,
    ],
  ],
  [
    'no-values-in-log-message',
    [`log.info('job done', { jobId });`, 'math.log.info2(`a ${b}`);', 'log.info(`constant`);'],
    ['log.info(`job ${jobId} done`);', 'this.logger.warn({ a: 1 }, `job ${jobId}`);'],
  ],
  [
    'log-caught-error',
    [
      `try { save(); } catch (error) { log.error('save failed', { error }); }`,
      `try { save(); } catch (e) { const message = String(e); log.error('failed', { message }); }`,
      `try { save(); } catch { log.warn('no cache'); }`,
      `log.error('no catch here');`,
      `try { listen(); } catch (e) { if (e.code === 'EADDRINUSE') log.error('port in use'); }`,
    ],
    [
      `try { save(); } catch (error) { log.error('save failed'); }`,
      `try { save(); } catch { log.error('save failed', { id }); }`,
    ],
  ],
  [
    'end-started-span',
    [
      `const span = startSpan('a'); try { work(); } finally { span.end(); }`,
      `function open() { const span = startSpan('a'); return span; }`,
      `const span = startSpan('a'); finish(span);`,
      `const { end } = startSpan('a'); end();`,
    ],
    [
      `startSpan('a');`,
      `const span = startSpan('a'); span.attributes.x = 1;`,
      `const span = startSpan('a'); headers(span.traceparent);`,
    ],
  ],
];

const directory = mkdtempSync(join(import.meta.dir, '.self-test-'));

try {
  const files = new Map<string, { rule: string; code: string; reports: boolean }>();

  for (const [rule, valid, invalid] of CASES) {
    [...valid, ...invalid].forEach((code, i) => {
      const name = `${rule}-${i}.ts`;

      files.set(name, { rule, code, reports: i >= valid.length });
      writeFileSync(join(directory, name), `${code}\nexport {};\n`);
    });
  }

  const config = join(directory, 'config.json');

  writeFileSync(
    config,
    JSON.stringify({
      categories: { correctness: 'off' },
      jsPlugins: [{ name: 'abbacchio', specifier: resolve(import.meta.dir, 'index.ts') }],
      rules: Object.fromEntries(CASES.map(([rule]) => [`abbacchio/${rule}`, 'error'])),
    }),
  );

  const run = Bun.spawnSync(
    ['bun', 'lint', '--no-script', '-c', config, '-f', 'json', '--no-ignore', directory],
    { cwd: import.meta.dir },
  );

  const output = run.stdout.toString();
  const start = output.indexOf('{');

  if (start === -1) throw new Error(`the linter did not run: ${output}${run.stderr}`);

  const { diagnostics } = JSON.parse(output.slice(start)) as {
    diagnostics: { code?: string; filename: string }[];
  };

  const failures = [...files].filter(([name, { rule, reports }]) => {
    const reported = diagnostics.some((d) => d.filename.endsWith(name) && d.code?.includes(rule));

    return reported !== reports;
  });

  for (const [, { rule, code, reports }] of failures) {
    console.error(`${rule} should ${reports ? '' : 'not '}report: ${code}`);
  }

  if (failures.length > 0) process.exit(1);

  process.stdout.write(`self-test ok: ${files.size} snippets\n`);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
