#!/usr/bin/env bun
/**
 * Fitness function: a thread's stored tool policy is read in one module
 * (openspec `agent-tool-policy`, packages/runtime/CLAUDE.md → "Tool policy").
 *
 * `threads.tool_policy` decides what a thread's agent is offered and may call.
 * On the runner only `packages/runtime/src/services/thread-context.ts` reads
 * it (`toolPolicyOf`, `toolPolicyIdOf`, the `offers*` predicates). This fails
 * on a read of the `.toolPolicy` field anywhere else in `packages/runtime/src`,
 * except:
 *
 * - copying the field into another `toolPolicy` field (`toolPolicy: t.toolPolicy`),
 *   which carries the value without deciding anything;
 * - the files in `REQUEST_INPUTS`, where `toolPolicy` is the policy a creation
 *   request names, not a thread row's column.
 *
 * Tests and `__tests__` are exempt. Exits non-zero on violation; `--self-test`
 * checks the fixtures.
 */

import { join } from 'node:path';

import { scanSources, stripComments } from './walk-sources';

const ROOT = join(import.meta.dir, '..', '..');
const SCANNED = ['packages/runtime/src'];
const OWNER = 'packages/runtime/src/services/thread-context.ts';
/** Files where `toolPolicy` is the requested policy's id, not a thread row field. */
const REQUEST_INPUTS = new Set([
  // Zod schema of the create-thread body.
  'packages/runtime/src/validation/schemas.ts',
  // createAndStartThread(params): the caller names a policy; the copy is resolved here.
  'packages/runtime/src/services/thread-service/create-context.ts',
  'packages/runtime/src/services/thread-service/create-scratch.ts',
]);
const EXCLUDED_FILES = /\.(test|spec)\.tsx?$/;
const FIELD_READ = /\??\.toolPolicy\b(?!\s*\()/g;
const PATH = String.raw`[\w$]+(?:\??\.[\w$]+)*`;
/** `toolPolicy: <path>` up to the read. */
const COPY_INTO_FIELD = new RegExp(String.raw`\btoolPolicy\s*:\s*${PATH}$`);
/** What may follow a copied read: the end of the property or of the object. */
const COPY_END = /^\s*(?:[,}\n]|$)/;

function isAllowedRead(code: string, index: number, matchLength: number): boolean {
  const lineStart = code.lastIndexOf('\n', index - 1) + 1;
  const before = code.slice(lineStart, index);
  const after = code.slice(index + matchLength);
  return COPY_INTO_FIELD.test(before) && COPY_END.test(after);
}

/** Violations for one source file (repo-relative path). */
export function classify(file: string, source: string): string[] {
  if (file === OWNER || REQUEST_INPUTS.has(file)) return [];
  const code = stripComments(source);
  const violations: string[] = [];
  for (const match of code.matchAll(FIELD_READ)) {
    const index = match.index ?? 0;
    if (isAllowedRead(code, index, match[0].length)) continue;
    const line = code.slice(0, index).split('\n').length;
    violations.push(
      `${file}:${line}: reads \`.toolPolicy\` directly; use a predicate from ${OWNER} (add one when no predicate names the axis)`,
    );
  }
  return violations;
}

function runSelfTest(): void {
  const runtime = 'packages/runtime/src/services/x.ts';
  const allowed: Array<[string, string]> = [
    [OWNER, 'return parseStoredToolPolicy(thread?.toolPolicy);'],
    ['packages/runtime/src/validation/schemas.ts', 'if (data.toolPolicy) {}'],
    [runtime, 'if (offersBrowser(thread)) return;'],
    [runtime, 'const id = toolPolicyIdOf(thread);'],
    [runtime, '// thread.toolPolicy used to be read here'],
    [runtime, 'return { id: t.id, toolPolicy: t.toolPolicy };'],
    [runtime, 'toolPolicy: thread.toolPolicy,'],
  ];
  const forbidden: Array<[string, string]> = [
    [runtime, "if (thread.toolPolicy?.includes('orchestrator')) return;"],
    [runtime, 'const policy = JSON.parse(thread.toolPolicy);'],
    [runtime, 'if (thread?.toolPolicy) {'],
    [runtime, 'toolPolicy: thread.toolPolicy ?? fallback,'],
  ];
  for (const [file, source] of allowed) {
    const v = classify(file, source);
    if (v.length)
      throw new Error(`self-test: expected no violation for ${source}:\n${v.join('\n')}`);
  }
  for (const [file, source] of forbidden) {
    if (classify(file, source).length === 0) {
      throw new Error(`self-test: expected a violation for ${file}: ${source}`);
    }
  }
  console.log('tool policy reads self-test ok');
}

function main(): void {
  if (process.argv.includes('--self-test')) runSelfTest();
  const violations = scanSources(ROOT, SCANNED, EXCLUDED_FILES, classify);
  if (violations.length > 0) {
    console.error(`Tool policy reads outside thread-context.ts:\n${violations.join('\n')}`);
    process.exit(1);
  }
  console.log('tool policy reads ok');
}

main();
