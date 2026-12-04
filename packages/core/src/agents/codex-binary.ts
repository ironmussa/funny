/**
 * Where the Codex CLI binary is: `CODEX_BINARY_PATH` / `CODEX_BIN` when set,
 * otherwise the native binary the `@openai/codex` package installs for this
 * platform (the one `@openai/codex-sdk` runs). Same lookup as the SDK's own,
 * which it does not export.
 */
import { existsSync, statSync } from 'fs';
import { createRequire } from 'module';
import { dirname, join } from 'path';

export interface CodexExecutable {
  path: string;
  /** Directories the vendored package ships helper tools in; prepend to PATH. */
  pathDirs: string[];
}

const TARGET_TRIPLES = new Map<string, string>(
  Object.entries({
    'linux-x64': 'x86_64-unknown-linux-musl',
    'android-x64': 'x86_64-unknown-linux-musl',
    'linux-arm64': 'aarch64-unknown-linux-musl',
    'android-arm64': 'aarch64-unknown-linux-musl',
    'darwin-x64': 'x86_64-apple-darwin',
    'darwin-arm64': 'aarch64-apple-darwin',
    'win32-x64': 'x86_64-pc-windows-msvc',
    'win32-arm64': 'aarch64-pc-windows-msvc',
  }),
);

const PLATFORM_PACKAGES = new Map<string, string>(
  Object.entries({
    'x86_64-unknown-linux-musl': '@openai/codex-linux-x64',
    'aarch64-unknown-linux-musl': '@openai/codex-linux-arm64',
    'x86_64-apple-darwin': '@openai/codex-darwin-x64',
    'aarch64-apple-darwin': '@openai/codex-darwin-arm64',
    'x86_64-pc-windows-msvc': '@openai/codex-win32-x64',
    'aarch64-pc-windows-msvc': '@openai/codex-win32-arm64',
  }),
);

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function existingDirs(...dirs: string[]): string[] {
  return dirs.filter((dir) => existsSync(dir));
}

/** The `@openai/codex` package that `@openai/codex-sdk` depends on, or null. */
function sdkCodexPackageJson(): string | null {
  try {
    // `@openai/codex` is a dependency of the SDK, not of funny itself.
    const sdkRequire = createRequire(import.meta.resolve('@openai/codex-sdk'));
    return sdkRequire.resolve('@openai/codex/package.json');
  } catch {
    return null;
  }
}

/**
 * The native binary of an `@openai/codex` package (given its package.json),
 * or null when its platform package is not installed.
 */
function vendoredCodex(codexPackageJson: string | null): CodexExecutable | null {
  const triple = TARGET_TRIPLES.get(`${process.platform}-${process.arch}`);
  const platformPackage = triple ? PLATFORM_PACKAGES.get(triple) : undefined;
  if (!triple || !platformPackage || !codexPackageJson) return null;
  const vendorRoot = platformVendorRoot(codexPackageJson, platformPackage);
  return vendorRoot ? binaryIn(join(vendorRoot, triple)) : null;
}

/** The `vendor` directory of the platform package `@openai/codex` depends on. */
function platformVendorRoot(codexPackageJson: string, platformPackage: string): string | null {
  try {
    const codexRequire = createRequire(codexPackageJson);
    return join(dirname(codexRequire.resolve(`${platformPackage}/package.json`)), 'vendor');
  } catch {
    return null;
  }
}

/** The binary in a vendored target directory, current layout first, then the legacy one. */
function binaryIn(packageRoot: string): CodexExecutable | null {
  const name = process.platform === 'win32' ? 'codex.exe' : 'codex';
  const packaged = join(packageRoot, 'bin', name);
  if (isFile(packaged) && isFile(join(packageRoot, 'codex-package.json'))) {
    return { path: packaged, pathDirs: existingDirs(join(packageRoot, 'codex-path')) };
  }
  const legacy = join(packageRoot, 'codex', name);
  if (isFile(legacy)) return { path: legacy, pathDirs: existingDirs(join(packageRoot, 'path')) };
  return null;
}

/**
 * The Codex binary to run: an explicit override, the vendored one, or `codex`
 * on PATH. An override that is npm's JavaScript launcher (`bin/codex.js`, what
 * the runtime sets when the bundled package is the only Codex) cannot be
 * spawned on Windows and needs Node elsewhere, so it is replaced with the
 * native binary that launcher would start.
 */
export function resolveCodexExecutable(env: NodeJS.ProcessEnv): CodexExecutable {
  const override = env.CODEX_BINARY_PATH || env.CODEX_BIN;
  if (override && /\.[cm]?js$/i.test(override)) {
    const launcherPackage = join(dirname(dirname(override)), 'package.json');
    const native = isFile(launcherPackage) ? vendoredCodex(launcherPackage) : null;
    if (native) return native;
  }
  if (override) return { path: override, pathDirs: [] };
  return vendoredCodex(sdkCodexPackageJson()) ?? { path: 'codex', pathDirs: [] };
}

/** `env` with `dirs` first on its PATH (whatever the key's case on Windows). */
export function withPathDirs(env: NodeJS.ProcessEnv, dirs: string[]): NodeJS.ProcessEnv {
  if (!dirs.length) return env;
  const next = { ...env };
  const keys = Object.keys(next).filter((key) => key.toLowerCase() === 'path');
  const key = keys.find((k) => k === 'PATH') ?? keys[0] ?? 'PATH';
  for (const other of keys) if (other !== key) delete next[other];
  const separator = process.platform === 'win32' ? ';' : ':';
  const existing = (next[key] ?? '').split(separator).filter((e) => e && !dirs.includes(e));
  next[key] = [...dirs, ...existing].join(separator);
  return next;
}
