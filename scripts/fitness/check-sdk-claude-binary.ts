#!/usr/bin/env bun
/**
 * Fitness function: installing funny does not bring the Claude Agent SDK's own
 * copy of Claude Code (openspec `claude-cli-from-host`,
 * packages/core/CLAUDE.md → "Claude Code executable"). A runner uses the host's Claude Code; the SDK's platform
 * packages (`@anthropic-ai/claude-agent-sdk-<platform>`, 300 MB or more each)
 * would only be downloaded and never run.
 *
 * It fails when:
 *
 * - a platform package the installed SDK lists is not mapped to the empty stub
 *   in the root `overrides` (an SDK bump that adds a platform shows here);
 * - the SDK is in the root `dependencies` (the published package would make a
 *   package manager fetch its platform package again: the bundles inline the
 *   SDK's JavaScript, so it belongs in `devDependencies`);
 * - a bundle build lists the SDK as external, or a built runtime bundle
 *   imports it by name (the published package could then not load it);
 * - a file named `claude` or `claude.exe` from one of those packages is on disk.
 *
 * Exits non-zero on violation; `--self-test` checks the fixtures.
 */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..', '..');
const SDK = '@anthropic-ai/claude-agent-sdk';
const STUB = 'file:./scripts/stubs/empty-package';
const PLATFORM_PACKAGE = /^@anthropic-ai\/claude-agent-sdk-[a-z0-9-]+$/;
const BUNDLE_BUILDS = ['packages/runtime/build.ts', 'packages/server/build.ts'];
const BUILT_BUNDLES = ['packages/runtime/dist/index.js'];
const BARE_IMPORT =
  /(?:from\s*|import\s*\(\s*|require\s*\(\s*)["']@anthropic-ai\/claude-agent-sdk(?:\/[^"']*)?["']/;

interface Manifest {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  overrides?: Record<string, string>;
  resolutions?: Record<string, string>;
}

async function readManifest(path: string): Promise<Manifest | null> {
  const file = Bun.file(path);
  if (!(await file.exists())) return null;
  // SAFETY: a package.json is an object; only its optional dependency maps are read.
  return (await file.json()) as Manifest;
}

/** Executables of the SDK's platform packages under one `node_modules`. */
function sdkExecutables(nodeModules: string): string[] {
  const found: string[] = [];
  const check = (dir: string) => {
    for (const name of ['claude', 'claude.exe']) {
      if (existsSync(join(dir, name))) found.push(join(dir, name));
    }
  };
  const scoped = (scopeDir: string) => {
    if (!existsSync(scopeDir)) return;
    for (const entry of readdirSync(scopeDir)) {
      if (entry.startsWith('claude-agent-sdk-')) check(join(scopeDir, entry));
    }
  };
  scoped(join(nodeModules, '@anthropic-ai'));
  const store = join(nodeModules, '.bun');
  if (existsSync(store)) {
    for (const entry of readdirSync(store)) {
      if (!entry.startsWith('@anthropic-ai+claude-agent-sdk')) continue;
      scoped(join(store, entry, 'node_modules', '@anthropic-ai'));
    }
  }
  return found;
}

/** The SDK belongs in `devDependencies`, and each of its platform packages is mapped to the stub. */
async function manifestViolations(root: string): Promise<string[]> {
  const manifest = (await readManifest(join(root, 'package.json'))) ?? {};
  // Bun applies `overrides` over `resolutions` (ignoring `resolutions` when both exist).
  const overrides = manifest.overrides ?? manifest.resolutions ?? {};
  const overrideField = manifest.overrides ? 'overrides' : 'resolutions';
  const violations: string[] = [];
  if (manifest.dependencies?.[SDK]) {
    violations.push(
      `package.json: ${SDK} is in "dependencies"; keep it in "devDependencies" (the bundles inline it)`,
    );
  }
  const sdk = await readManifest(join(root, 'node_modules', SDK, 'package.json'));
  for (const name of Object.keys(sdk?.optionalDependencies ?? {})) {
    if (PLATFORM_PACKAGE.test(name) && overrides[name] !== STUB) {
      violations.push(`package.json: "${overrideField}" does not map ${name} to ${STUB}`);
    }
  }
  return violations;
}

/** `message` when the file exists and its text matches. */
async function fileViolation(
  path: string,
  matches: (text: string) => boolean,
  message: string,
): Promise<string[]> {
  const file = Bun.file(path);
  if (!(await file.exists())) return [];
  return matches(await file.text()) ? [message] : [];
}

/** No bundle build lists the SDK as external, and no built bundle imports it by name. */
async function bundleViolations(root: string): Promise<string[]> {
  const builds = BUNDLE_BUILDS.map((build) =>
    fileViolation(
      join(root, build),
      (text) => text.includes(`'${SDK}'`),
      `${build}: lists ${SDK} as external; the bundle must inline it`,
    ),
  );
  const bundles = BUILT_BUNDLES.map((bundle) =>
    fileViolation(
      join(root, bundle),
      (text) => BARE_IMPORT.test(text),
      `${bundle}: imports ${SDK} by name; the bundle must inline it`,
    ),
  );
  return (await Promise.all([...builds, ...bundles])).flat();
}

/** Violations for one checkout. */
export async function check(root: string): Promise<string[]> {
  const installed = sdkExecutables(join(root, 'node_modules')).map(
    (executable) =>
      `${executable}: the SDK's own Claude Code is installed; check "overrides", then delete it`,
  );
  return [...(await manifestViolations(root)), ...(await bundleViolations(root)), ...installed];
}

async function runSelfTest(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'sdk-claude-binary-'));
  const write = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  const linux = `${SDK}-linux-x64`;
  const sdkManifest = JSON.stringify({ optionalDependencies: { [linux]: '1.0.0' } });
  const expectViolation = async (what: string, fragment: string) => {
    const found = await check(root);
    if (!found.some((v) => v.includes(fragment))) {
      throw new Error(`self-test: expected a violation for ${what}, got:\n${found.join('\n')}`);
    }
  };
  try {
    write(`node_modules/${SDK}/package.json`, sdkManifest);
    write('package.json', JSON.stringify({ overrides: { [linux]: STUB } }));
    write('packages/runtime/build.ts', "external: ['playwright']");
    write('packages/runtime/dist/index.js', 'var query = () => {};');
    const clean = await check(root);
    if (clean.length > 0) throw new Error(`self-test: expected no violation:\n${clean.join('\n')}`);

    write('package.json', JSON.stringify({ overrides: {} }));
    await expectViolation('a platform package without an override', 'does not map');

    write(
      'package.json',
      JSON.stringify({ overrides: { [linux]: STUB }, dependencies: { [SDK]: '^1.0.0' } }),
    );
    await expectViolation('the SDK in dependencies', '"dependencies"');
    write('package.json', JSON.stringify({ overrides: { [linux]: STUB } }));

    write('packages/runtime/build.ts', `external: ['${SDK}']`);
    await expectViolation('the SDK as an external', 'as external');
    write('packages/runtime/build.ts', "external: ['playwright']");

    write('packages/runtime/dist/index.js', `import { query } from "${SDK}";`);
    await expectViolation('a bare import in the bundle', 'by name');
    write('packages/runtime/dist/index.js', 'var query = () => {};');

    write(`node_modules/${linux}/claude`, '');
    await expectViolation('a hoisted executable', 'own Claude Code');
    rmSync(join(root, 'node_modules', linux), { recursive: true });

    write(
      `node_modules/.bun/@anthropic-ai+claude-agent-sdk-win32-x64@1.0.0/node_modules/${SDK}-win32-x64/claude.exe`,
      '',
    );
    await expectViolation("an executable in Bun's store", 'own Claude Code');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  console.log('sdk claude binary self-test ok');
}

async function main(): Promise<void> {
  if (process.argv.includes('--self-test')) await runSelfTest();
  const violations = await check(ROOT);
  if (violations.length > 0) {
    console.error(
      `The Claude Agent SDK's own Claude Code must not be installed:\n${violations.join('\n')}`,
    );
    process.exit(1);
  }
  console.log('sdk claude binary ok');
}

await main();
