// The check of `.funny/automations/bundle-size.yaml`: builds the client and prints
// what makes it heavy to open: the code a signed-in page downloads before it
// shows anything.
//
//   bun scripts/bundle-size.ts
//
// Three kinds of finding, the largest first:
//   startup-size                 the startup is over its budget (`STARTUP_BUDGET_KB`)
//   startup-package:<package>    a dependency that is a large part of it
//   duplicate-package:<package>  two versions of one dependency in the bundle
//
// The build stays in memory. The check fails when the build fails.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

/**
 * The startup's size, compressed with gzip, that needs no reason. It was 1,163 KB
 * on 2026-12-26: raise it in the change that has a reason to weigh more.
 */
const STARTUP_BUDGET_KB = 1_220;
/** Of a package's code that stayed in the bundle, before minifying. */
const MIN_PACKAGE_KB = 150;
/** The interface is drawn with it: it cannot wait. */
const NEEDED_AT_ONCE = new Set(['react-dom']);
const MIN_DUPLICATE_KB = 10;
const MAX_LISTED = 12;

const CLIENT = join(import.meta.dir, '..', 'packages', 'client');
/** The page's own script, and what it loads at once for a signed-in user. */
const STARTUP_MODULES = ['/packages/client/src/main.tsx', '/packages/client/src/App.tsx'];

/** A chunk of the build, as far as this check reads it. */
export interface Chunk {
  fileName: string;
  code: string;
  imports: string[];
  /** The modules in it, each with the length of the code that stayed, before minifying. */
  modules: Record<string, { renderedLength: number }>;
}

const kilobytes = (bytes: number) => Math.round(bytes / 1024);

/** The chunks with the startup's modules and all that they import: nothing shows before them. */
export function startupChunks(chunks: readonly Chunk[]): Chunk[] {
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const roots = STARTUP_MODULES.map((module) => {
    const root = chunks.find(({ modules }) =>
      Object.keys(modules).some((id) => id.replaceAll('\\', '/').endsWith(module)),
    );
    if (!root) throw new Error(`no chunk of the build has ${module}`);
    return root;
  });
  const reached = new Set<Chunk>();
  const pending = [...roots];
  for (let chunk = pending.pop(); chunk; chunk = pending.pop()) {
    if (reached.has(chunk)) continue;
    reached.add(chunk);
    pending.push(...chunk.imports.flatMap((name) => byName.get(name) ?? []));
  }
  return [...reached];
}

/** The package and version of a module in `node_modules`, or null for the repository's own. */
export function packageOf(id: string): { name: string; version: string } | null {
  const path = id.replaceAll('\\', '/');
  const at = path.lastIndexOf('/node_modules/');
  if (at < 0) return null;
  const name = /^(?:@[^/]+\/)?[^/]+/.exec(path.slice(at + '/node_modules/'.length))?.[0];
  if (!name) return null;
  // Bun installs each version at `node_modules/.bun/<name>@<version>+<hash>/`.
  const installed = /\/\.bun\/(@?[^/@]+)@([^/+]+)[^/]*\/node_modules\/$/.exec(
    path.slice(0, at + '/node_modules/'.length),
  );
  return { name, version: installed?.[2] ?? '' };
}

interface PackageSize {
  name: string;
  bytes: number;
  versions: Map<string, number>;
}

/** The dependencies in some chunks, the largest first. */
function packageSizes(chunks: readonly Chunk[]): PackageSize[] {
  const sizes = new Map<string, PackageSize>();
  for (const { modules } of chunks) {
    for (const [id, { renderedLength }] of Object.entries(modules)) {
      const from = packageOf(id);
      if (!from || renderedLength === 0) continue;
      const size = sizes.get(from.name) ?? { name: from.name, bytes: 0, versions: new Map() };
      size.bytes += renderedLength;
      size.versions.set(from.version, (size.versions.get(from.version) ?? 0) + renderedLength);
      sizes.set(from.name, size);
    }
  }
  return [...sizes.values()].sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
}

/** The findings for a build. */
export function bundleFindings(chunks: readonly Chunk[], budgetKb = STARTUP_BUDGET_KB): string[] {
  const startup = startupChunks(chunks);
  const packages = packageSizes(startup);
  const findings: { id: string }[] = [];

  const compressed = kilobytes(startup.reduce((sum, { code }) => sum + gzipSync(code).length, 0));
  if (compressed > budgetKb) {
    findings.push({
      id: 'startup-size',
      ...{ compressedKb: compressed, budgetKb },
      chunks: startup
        .map(({ fileName, code }) => ({ fileName, kb: kilobytes(code.length) }))
        .sort((a, b) => b.kb - a.kb)
        .slice(0, MAX_LISTED)
        .map(({ fileName, kb }) => `${fileName.replace(/^assets\/|-[\w-]{8}\.js$/g, '')} ${kb} KB`),
      packages: packages
        .slice(0, MAX_LISTED)
        .map(({ name, bytes }) => `${name} ${kilobytes(bytes)} KB`),
    });
  }
  for (const { name, bytes } of packages) {
    if (kilobytes(bytes) < MIN_PACKAGE_KB) break;
    if (NEEDED_AT_ONCE.has(name)) continue;
    findings.push({ id: `startup-package:${name}`, ...{ kb: kilobytes(bytes) } });
  }
  for (const { name, versions } of packageSizes(chunks)) {
    // The largest copy is the one that has to be there.
    const [largest = 0, ...rest] = [...versions.values()].sort((a, b) => b - a);
    const extra = rest.reduce((sum, bytes) => sum + bytes, 0);
    if (largest === 0 || kilobytes(extra) < MIN_DUPLICATE_KB) continue;
    findings.push({
      id: `duplicate-package:${name}`,
      ...{ extraKb: kilobytes(extra) },
      versions: [...versions].map(([version, size]) => `${version} ${kilobytes(size)} KB`).sort(),
    });
  }
  return findings.map((finding) => JSON.stringify(finding));
}

if (import.meta.main) {
  // Vite reads its configuration, and the files it names, from the client's folder.
  process.chdir(CLIENT);
  const { build } = await import(Bun.resolveSync('vite', CLIENT));
  // Empty, for the plugin that compresses what the build wrote; `dist` may not exist.
  const outDir = mkdtempSync(join(tmpdir(), 'bundle-size-'));
  process.on('exit', () => rmSync(outDir, { recursive: true, force: true }));
  const built = await build({ root: CLIENT, logLevel: 'error', build: { write: false, outDir } });
  const [{ output }] = [built].flat();
  const chunks: Chunk[] = output.filter(({ type }: { type: string }) => type === 'chunk');
  for (const finding of bundleFindings(chunks)) console.log(finding);
}
