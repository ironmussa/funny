// Runs betterleaks (https://github.com/betterleaks/betterleaks), the secret
// scanner, with the repository's config (.betterleaks.toml). The binary is
// pinned: it is downloaded once per version into the user cache directory and
// checked against the SHA-256 below before it is ever run.
//
//   bun scripts/betterleaks.ts                 every file of the checkout (.gitignore applies)
//   bun scripts/betterleaks.ts --staged        the staged changes (the pre-commit hook)
//   bun scripts/betterleaks.ts --since <ref>   the commits after <ref> (pull requests in CI)
//   bun scripts/betterleaks.ts <args...>       any other betterleaks command
//
// Set BETTERLEAKS_BIN to use a binary of your own instead of the pinned one.

import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const VERSION = '1.10.1';

/** From the release's checksums.txt, keyed by `${platform}-${arch}`. */
const ASSETS = new Map(
  Object.entries({
    'linux-x64': {
      file: `betterleaks_${VERSION}_linux_x64.tar.gz`,
      sha256: 'c174b42d7aa60caf58c0c3e555c0e4bed01fe6b0d99a412bce777b5af4ce913e',
    },
    'linux-arm64': {
      file: `betterleaks_${VERSION}_linux_arm64.tar.gz`,
      sha256: '62a63199f9f61a6b5e5a6f58f048493db20fbc8c770014f4d903a4d97886e1bf',
    },
    'darwin-x64': {
      file: `betterleaks_${VERSION}_darwin_x64.tar.gz`,
      sha256: '1ae2e3885d161918d8ad2e911e205e73f0d9ffba52c85b38126586c52d355ef4',
    },
    'darwin-arm64': {
      file: `betterleaks_${VERSION}_darwin_arm64.tar.gz`,
      sha256: 'ca91eb3b006f15478411f235b5e2712fb15cea74f6701ebadc2364efe0af1403',
    },
    'win32-x64': {
      file: `betterleaks_${VERSION}_windows_x64.zip`,
      sha256: '53d4b37635a999992fb8e1d79f8215279315cbb3b4139314289b69407e79143d',
    },
    'win32-arm64': {
      file: `betterleaks_${VERSION}_windows_arm64.zip`,
      sha256: 'f93d26dfc7b939f967c74e3f908b44faec1b1cb6ffb29c75c0a1d7e713ab8f70',
    },
  }),
);

const ROOT = resolve(import.meta.dir, '..');
const CONFIG = join(ROOT, '.betterleaks.toml');

function fail(message: string): never {
  console.error(`betterleaks: ${message}`);
  process.exit(2);
}

function cacheDir(): string {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    return join(process.env.LOCALAPPDATA, 'funny', 'betterleaks', VERSION);
  }
  const base = process.env.XDG_CACHE_HOME || join(homedir(), '.cache');
  return join(base, 'funny', 'betterleaks', VERSION);
}

async function ensureBinary(): Promise<string> {
  if (process.env.BETTERLEAKS_BIN) return process.env.BETTERLEAKS_BIN;

  const key = `${process.platform}-${process.arch}`;
  const asset = ASSETS.get(key);
  if (!asset) fail(`no pinned release for ${key}; set BETTERLEAKS_BIN to a betterleaks binary`);

  const dir = cacheDir();
  const bin = join(dir, process.platform === 'win32' ? 'betterleaks.exe' : 'betterleaks');
  if (await Bun.file(bin).exists()) return bin;

  const url = `https://github.com/betterleaks/betterleaks/releases/download/v${VERSION}/${asset.file}`;
  console.error(`betterleaks: downloading ${VERSION} for ${key}`);
  const response = await fetch(url);
  if (!response.ok) fail(`download failed (${response.status}): ${url}`);
  const bytes = new Uint8Array(await response.arrayBuffer());

  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== asset.sha256) {
    fail(`checksum mismatch for ${asset.file}: expected ${asset.sha256}, got ${digest}`);
  }

  // Extract into a temporary directory next to the cache, then move the
  // binary into place, so a concurrent or interrupted run never sees half a file.
  await mkdir(dir, { recursive: true });
  const work = await mkdtemp(join(tmpdir(), 'betterleaks-'));
  try {
    const archive = join(work, asset.file);
    await Bun.write(archive, bytes);
    const tar = Bun.spawnSync(['tar', '-xf', archive, '-C', work], { stderr: 'inherit' });
    if (tar.exitCode !== 0) fail(`could not extract ${asset.file}`);
    const extracted = join(work, process.platform === 'win32' ? 'betterleaks.exe' : 'betterleaks');
    await chmod(extracted, 0o755);
    await rename(extracted, bin);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  return bin;
}

function commandFor(args: string[]): string[] {
  if (args.length === 0) return ['dir', ROOT];
  if (args[0] === '--staged') return ['git', '--pre-commit', '--staged', ROOT];
  if (args[0] === '--since') {
    const ref = args[1];
    if (!ref) fail('--since needs a git ref');
    return ['git', `--log-opts=${ref}..HEAD`, ROOT];
  }
  return args;
}

const args = commandFor(Bun.argv.slice(2));
const configChosen = args.some((arg) => arg === '-c' || arg.startsWith('--config'));
const defaults = ['--no-banner', '--redact', ...(configChosen ? [] : ['--config', CONFIG])];

const run = Bun.spawnSync([await ensureBinary(), ...args, ...defaults], {
  cwd: ROOT,
  stdio: ['inherit', 'inherit', 'inherit'],
});
process.exit(run.exitCode ?? 1);
