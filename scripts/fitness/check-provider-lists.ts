#!/usr/bin/env bun
/**
 * Fitness function: the list of agent providers is written once
 * (packages/core/CLAUDE.md → "Agents").
 *
 * `PROVIDER_DESCRIPTORS` (`packages/shared/src/provider-descriptors.ts`) says
 * which providers there are and what each can do. A second list, or a chain of
 * `provider === '…'`, forgets the next provider without an error. This fails on
 * code that names four or more providers within a few lines, outside the files
 * that own one entry per provider and do not compile when one is missing.
 *
 * Naming one to three is allowed: a real difference of a provider, or the
 * allow-list of a security rule. Comments, tests and stories are exempt.
 * Exits non-zero on violation; `--self-test` checks the fixtures.
 */

import { join } from 'node:path';

import { PROVIDER_IDS } from '../../packages/shared/src/provider-descriptors';
import { checkFixtures, runCheck, stripComments } from './walk-sources';

const OWNERS = new Set([
  'packages/shared/src/provider-descriptors.ts',
  'packages/shared/src/provider-manifests.ts',
  // MODEL_REGISTRY: one catalog per provider, checked with `satisfies Record<ProviderId, …>`.
  'packages/shared/src/models.ts',
  // One process class per provider, checked with `Record<…>`.
  'packages/core/src/agents/process-factory.ts',
]);
const LIMIT = 4;
const WINDOW_LINES = 10;
/** A provider id as a quoted string, or as an object key. */
const NAMED = new RegExp(
  String.raw`(['"\x60])(${PROVIDER_IDS.join('|')})\1|(?:^|[{,])\s*(${PROVIDER_IDS.join('|')})\s*:`,
  'g',
);

/** Violations for one source file (repo-relative path). */
export function classify(file: string, source: string): string[] {
  if (OWNERS.has(file)) return [];
  const named = stripComments(source)
    .split('\n')
    .map((line) => [...line.matchAll(NAMED)].map((match) => match[2] ?? match[3]));
  for (let start = 0; start < named.length; start++) {
    if (named[start]?.length === 0) continue;
    const ids = new Set(named.slice(start, start + WINDOW_LINES).flat());
    if (ids.size >= LIMIT) {
      return [
        `${file}:${start + 1}: names ${[...ids].join(', ')}; derive it from PROVIDER_IDS or a capability of the descriptor (packages/shared/src/provider-descriptors.ts)`,
      ];
    }
  }
  return [];
}

const FILE = 'packages/client/src/lib/x.ts';

runCheck({
  root: join(import.meta.dir, '..', '..'),
  roots: ['api', 'client', 'client-core', 'core', 'runtime', 'server', 'shared', 'workflows'].map(
    (name) => `packages/${name}/src`,
  ),
  exclude: /\.(test|spec|stories)\.tsx?$/,
  classify,
  name: 'provider lists',
  failure: 'Lists of providers written by hand',
  selfTest: () =>
    checkFixtures(
      classify,
      [
        ['packages/shared/src/models.ts', "['claude', 'codex', 'pi', 'grok']"],
        [FILE, "const READ_ONLY = ['claude', 'codex'];"],
        [FILE, "// 'claude', 'codex', 'pi', 'grok'"],
        [FILE, `a('claude');${'\n'.repeat(20)}b('codex', 'pi', 'grok');`],
        [FILE, "['claude', 'claude', 'claude', 'claude']"],
      ],
      [
        [FILE, "const ALL = ['claude', 'codex', 'pi', 'grok'];"],
        [FILE, 'const LABELS = {\n  claude: 1,\n  codex: 2,\n  cursor: 3,\n  grok: 4,\n};'],
        [
          FILE,
          "if (p === 'claude') return 1;\nif (p === 'codex') return 1;\nif (p === 'pi') return 1;\nif (p === 'grok') return 1;",
        ],
      ],
    ),
});
