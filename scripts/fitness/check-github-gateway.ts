#!/usr/bin/env bun
/**
 * Fitness function: a funny process talks to GitHub's API through one gateway
 * (packages/core/CLAUDE.md → "GitHub API gateway").
 *
 * `packages/core/src/github-api/` is the only code that sends a request to
 * `api.github.com`: it shares concurrent reads, keeps answers and confirms
 * them with their ETag, waits out a credential's rate limit, ends every call
 * with a timeout and reports it. A `fetch` to the API anywhere else has none
 * of that, and its rate limit is invisible to every other caller.
 *
 * This fails on the API's host named in code outside the gateway. The one
 * other file allowed is the core client that resolves which gateway a caller
 * gets (it compares against the default API root). Tests and comments are
 * exempt. Exits non-zero on violation; `--self-test` checks the fixtures.
 */

import { join } from 'node:path';

import { checkFixtures, runCheck, stripComments } from './walk-sources';

const ROOT = join(import.meta.dir, '..', '..');
const SCANNED = [
  'packages/core/src',
  'packages/runtime/src',
  'packages/server/src',
  'packages/shared/src',
  'packages/sandbox/src',
];
const GATEWAY = 'packages/core/src/github-api/';
const ALLOWED = new Set(['packages/core/src/github-app/installation-tokens.ts']);
const EXCLUDED_FILES = /\.(test|spec)\.tsx?$/;
const API_HOST = /api\.github\.com/g;

const isExempt = (file: string): boolean =>
  file.startsWith(GATEWAY) || ALLOWED.has(file) || file.includes('/__tests__/');

/** Violations for one source file (repo-relative path). */
export function classify(file: string, source: string): string[] {
  if (isExempt(file)) return [];
  const code = stripComments(source);
  return [...code.matchAll(API_HOST)].map((match) => {
    const line = code.slice(0, match.index).split('\n').length;
    return `${file}:${line}: names api.github.com; call GitHub through the gateway (\`githubGateway\` in @funny/core/github-api, or createRepoGithub / createGithubRest / githubApiFetch built on it)`;
  });
}

function selfTest(): void {
  const route = 'packages/runtime/src/routes/github/x.ts';
  checkFixtures(
    classify,
    [
      [`${GATEWAY}gateway.ts`, "const api = options.api ?? 'https://api.github.com';"],
      [route, "const res = await githubApiFetch('/user', token);"],
      [route, '// used to fetch https://api.github.com/user here'],
      ['packages/runtime/src/__tests__/x.ts', "fetch('https://api.github.com/user')"],
      [route, "await fetch('https://github.com/login/device/code')"],
    ],
    [
      [route, "await fetch('https://api.github.com/user', { headers })"],
      [route, "const GITHUB_API = 'https://api.github.com';"],
      ['packages/server/src/services/x.ts', 'fetch(`https://api.github.com${path}`)'],
    ],
  );
}

runCheck({
  root: ROOT,
  roots: SCANNED,
  exclude: EXCLUDED_FILES,
  classify,
  selfTest,
  name: 'github gateway',
  failure: 'GitHub API calls outside the gateway',
});
