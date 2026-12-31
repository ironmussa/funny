#!/usr/bin/env bun
// Runs tests on a machine of InstaBox instead of this computer, with the files of
// this checkout as they are now, uncommitted changes included.
//
//   bun scripts/remote-test.ts                   run the client's suite
//   bun scripts/remote-test.ts -- <command>      run another command, from the repository root
//   bun scripts/remote-test.ts --keep            do not delete the machine; prints its name
//   bun scripts/remote-test.ts --machine <name>  run again on a kept machine
//   bun scripts/remote-test.ts rm <name>         delete a kept machine
//   bun scripts/remote-test.ts image             make the image now (runs do it by themselves)
//
// Every run gets its own machine, so runs never wait for each other, and it is
// deleted when the run ends, whatever the result. InstaBox deletes it by itself
// after an hour if this process dies first. A command may take 10 minutes at most.
//
// Machines start from an image that holds the tools, the dependencies and the files
// of some checkout. It never has to match this one: a run sends what differs, and
// installs or builds again what that touches. The first run makes the image, and a
// run that finds it a week old has a new one made in the background.
// More: docs/guides/sandbox-images.md
//
// Runs on the checkout of the current directory. Exits with the command's own code,
// or 75 when InstaBox could not run it to its end: that says nothing about the tests.
//
// Needs INSTABOX_API_KEY: a secret of the project in funny gives it to the agents and
// to funny_run_checks. Files git ignores (.env among them) are never sent, nor
// untracked files that look like credentials.

import { createHash } from 'node:crypto';
import { closeSync, lstatSync, mkdtempSync, openSync, readlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { machineStepLine, type TestMachineStepId } from '../packages/shared/src/test-progress';
import {
  type ExecExit,
  Instabox,
  InstaboxError,
  MAX_EXEC_SECONDS,
  MACHINE_STEPS_VAR,
  NOT_RUN,
  type Snapshot,
} from './lib/instabox';

/** The checkout of the current directory: the pre-push hook tests one that is not this script's. */
const ROOT =
  Bun.spawnSync(['git', 'rev-parse', '--show-toplevel'], { stderr: 'ignore' })
    .stdout.toString()
    .trim() || join(import.meta.dir, '..');
const DEFAULT_COMMAND = 'bun run --cwd packages/client test';
const BUN_VERSION = '1.5.0';

const REMOTE_REPO = '/data/funny';
const REMOTE_STATE = '/data/funny-sync/state.json';
const REMOTE_FILES = '/data/funny-sync/files.tgz';
const REMOTE_DELETED = '/data/funny-sync/deleted';
const REMOTE_PRESENT = '/data/funny-sync/present';
const REMOTE_TOUCHED = '/data/funny-sync/touched';

const IMAGE_PREFIX = 'funny-tests-';
const BUILDER_PREFIX = 'funny-image-';
const DAY_MS = 24 * 3600 * 1000;
/** A run that finds the image older than this has a new one made. */
const RENEW_AFTER_MS = 7 * DAY_MS;
/** An image of another base that nobody renewed for this long is of no branch in use. */
const ABANDONED_AFTER_MS = 14 * DAY_MS;
/** How long a run waits for the first image when another run is making it. */
const FIRST_IMAGE_WAIT_MS = 15 * 60_000;
const SIZE = { vcpus: 8, memMiB: 16 * 1024 };
const DELETE_AFTER_SECONDS = 3600;
const KEPT_IDLE_SECONDS = 900;

/**
 * A new machine reads each file of its image from the provider's storage the first
 * time, one by one as a test imports them: the first test of a suite once took 31 s,
 * and takes 1 s after this. It reads them many at once, for 30 s at most.
 */
const READ_AHEAD =
  "find node_modules packages -type f -size -1024k ! -name '*.map' ! -name '*.d.ts' -print0 | " +
  'timeout 30 xargs -0 -P 32 -n 200 cat > /dev/null 2>&1; true';

const SHELL_SETUP = 'export PATH="$HOME/.bun/bin:$PATH" CI=1 FUNNY_TEST_QUEUE=off; ulimit -n 65536';
const INSTALL = 'bun install --frozen-lockfile';
const BUILD_NATIVE = 'bun run build:native';
const IMAGE_SETUP = [
  `curl -fsSL https://bun.sh/install | bash -s bun-v${BUN_VERSION}`,
  // As in CI: the renderer benchmark's addon links libxkbcommon-x11, and GitHub's machines have lsof.
  'sudo apt-get update -qq && sudo apt-get install -y -qq --no-install-recommends libxkbcommon-x11-0 lsof',
  'rustup toolchain install stable --profile minimal && rustup default stable',
];

/**
 * What an image has that a run cannot bring up to date by itself. A branch that
 * changes it, such as the version of Bun, gets an image of its own. The number is
 * for a change of what `REMOTE_STATE` holds.
 */
const BASE = createHash('sha256')
  .update(JSON.stringify([1, REMOTE_REPO, IMAGE_SETUP]))
  .digest('hex')
  .slice(0, 8);

/** Path → what identifies its content and mode. */
export type Manifest = Record<string, string>;

export interface Sync {
  changed: string[];
  deleted: string[];
}

/** What to send so that a machine with `remote` has exactly `local`. */
export function planSync(local: Manifest, remote: Manifest): Sync {
  return {
    changed: Object.keys(local).filter((path) => local[path] !== remote[path]),
    deleted: Object.keys(remote).filter((path) => !(path in local)),
  };
}

const isDependencyFile = (path: string) =>
  path === 'bun.lock' || basename(path) === 'package.json' || path.startsWith('patches/');

/** The commands a machine needs after a sync, before what reads their result. */
export function setupAfter({ changed, deleted }: Sync): string[] {
  const paths = [...changed, ...deleted];
  return [
    ...(paths.some(isDependencyFile) ? [INSTALL] : []),
    ...(paths.some((path) => path.startsWith('packages/native-git/')) ? [BUILD_NATIVE] : []),
  ];
}

/** Suites that CI runs without the native module too. A longer command line could run anything. */
const WITHOUT_NATIVE =
  /^bun run --cwd packages\/(client|client-core|server) test[\w:-]*( [\w./ -]*)?$/;

/** The part of the pending setup that `command` needs; the rest stays pending. */
export function setupFor(command: string, pending: string[]): string[] {
  return pending.filter((cmd) => cmd !== BUILD_NATIVE || !WITHOUT_NATIVE.test(command));
}

/** Whether an untracked file could hold a credential, by its name. */
export function looksSecret(path: string): boolean {
  return /^(\.env(\..+)?|\.npmrc|\.netrc|id_(rsa|ed25519|ecdsa).*|.*\.(pem|key|p12|pfx|keystore)|.*(credential|secret|token).*\.(json|ya?ml|txt|local|toml))$/i.test(
    basename(path),
  );
}

export interface Options {
  action: 'run' | 'image' | 'rm';
  command: string;
  isKept: boolean;
  machine?: string;
}

const MACHINE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

function machineName(value: string | undefined): string {
  if (!value || !MACHINE_NAME.test(value)) throw new Error('Give the name of a kept machine');
  return value;
}

const shellArg = (arg: string) =>
  /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`;

/** The command from `argv[start]` on. Bun itself takes away a `--` that comes first. */
function commandFrom(argv: string[], start: number): string {
  const args = argv.slice(argv[start] === '--' ? start + 1 : start);
  // One argument is a shell command; several are what the shell here already took apart.
  const command = args.length === 1 ? args[0] : args.map(shellArg).join(' ');
  if (!command.trim()) throw new Error('Give a command after --');
  return command;
}

function parseRun(argv: string[]): Options {
  const options: Options = { action: 'run', command: DEFAULT_COMMAND, isKept: false };
  let next = 0;
  for (; argv[next]?.startsWith('--') && argv[next] !== '--'; next++) {
    const flag = argv[next];
    if (flag === '--keep') options.isKept = true;
    else if (flag === '--machine') options.machine = machineName(argv[++next]);
    else throw new Error(`Unknown argument: ${flag}`);
  }
  return next < argv.length ? { ...options, command: commandFrom(argv, next) } : options;
}

export function parseOptions(argv: string[]): Options {
  const [action, name] = argv;
  if (action === 'image') return { ...parseRun([]), action };
  if (action === 'rm') return { ...parseRun([]), action, machine: machineName(name) };
  return parseRun(argv);
}

/** The machine's paths as this checkout's, so that a failure names a file that is here. */
export const toLocalPaths = (text: string, root: string) =>
  text.replaceAll(`${REMOTE_REPO}/`, `${root}/`);

const say = (message: string) => process.stderr.write(`[remote-test] ${message}\n`);

/** Says that the run went on to `id`, to who shows its progress. */
function enter(id: TestMachineStepId): void {
  if (process.env[MACHINE_STEPS_VAR]) process.stdout.write(`${machineStepLine(id)}\n`);
}

async function timed<T>(label: string, work: () => Promise<T>): Promise<T> {
  const started = performance.now();
  const result = await work();
  say(`${label}: ${((performance.now() - started) / 1000).toFixed(1)} s`);
  return result;
}

function run(cmd: string[], stdin?: string): Buffer {
  const result = Bun.spawnSync(cmd, {
    cwd: ROOT,
    stdin: stdin === undefined ? 'ignore' : Buffer.from(stdin),
    maxBuffer: 1024 * 1024 * 1024,
  });
  if (!result.success) throw new Error(`${cmd.slice(0, 2).join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}

const gitPaths = (...args: string[]) =>
  run(['git', 'ls-files', '-z', ...args])
    .toString()
    .split('\0')
    .filter(Boolean);

interface Checkout {
  manifest: Manifest;
  /** Untracked files left out. */
  skipped: string[];
}

interface DiskFile {
  path: string;
  /** What git holds for it; empty when only the disk knows. */
  blob: string;
}

/** The files git tracks. `ls-files` prints `<mode> <blob> <stage>\t<path>`. */
const trackedFiles = (): DiskFile[] =>
  gitPaths('--stage').map((entry) => {
    const [info = '', path = ''] = entry.split('\t');
    return { path, blob: info.split(' ')[1] ?? '' };
  });

function hashFiles(paths: string[]): Map<string, string> {
  if (paths.length === 0) return new Map();
  const hashes = run(['git', 'hash-object', '--stdin-paths'], paths.join('\n'))
    .toString()
    .trim()
    .split('\n');
  return new Map(paths.map((path, i) => [path, hashes[i] ?? '']));
}

/** A file's entry in the manifest, or null when it is not on disk. */
function entryOf(path: string, blobOf: () => string): string | null {
  const stat = lstatSync(join(ROOT, path), { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) return `link:${readlinkSync(join(ROOT, path))}`;
  return stat?.isFile() ? `${stat.mode & 0o100 ? 'x' : '-'}${blobOf()}` : null;
}

const isRegularFile = (path: string) =>
  lstatSync(join(ROOT, path), { throwIfNoEntry: false })?.isFile() === true;

/** The files of the checkout as they are on disk. */
function readCheckout(): Checkout {
  const untracked = gitPaths('--others', '--exclude-standard');
  const sent = untracked.filter((path) => !looksSecret(path));
  // Git's own blob is right for every other file.
  const hashes = hashFiles(
    [...new Set([...gitPaths('--modified'), ...sent])].filter(isRegularFile),
  );

  const manifest: Manifest = {};
  for (const { path, blob } of [...trackedFiles(), ...sent.map((path) => ({ path, blob: '' }))]) {
    const entry = entryOf(path, () => hashes.get(path) ?? blob);
    if (entry !== null) manifest[path] = entry;
  }
  return { manifest, skipped: untracked.filter(looksSecret) };
}

export interface Images {
  /** The newest one a run of this script can start from. */
  current?: Snapshot;
  isOld: boolean;
  /** What a new image leaves without a use. */
  replaced: Snapshot[];
}

/**
 * The images among the account's snapshots. Another branch may have another base
 * and use the same account, so its image is only deleted once it is abandoned.
 */
export function imagesOf(snapshots: Snapshot[], base: string, now: number): Images {
  const age = ({ createdAt }: Snapshot) => now - Date.parse(createdAt ?? '');
  const images = snapshots.filter((s) => s.name?.startsWith(IMAGE_PREFIX) && s.status === 'ready');
  const isOurs = ({ name }: Snapshot) => name?.startsWith(`${IMAGE_PREFIX}${base}-`) === true;
  const [current, ...older] = images.filter(isOurs).sort((a, b) => age(a) - age(b));
  const abandoned = images.filter((image) => !isOurs(image) && age(image) > ABANDONED_AFTER_MS);
  return {
    current,
    isOld: current !== undefined && age(current) > RENEW_AFTER_MS,
    replaced: [...older, ...abandoned],
  };
}

function explain({ exitCode, timedOut, oomKilled }: ExecExit): string {
  if (timedOut) return `stopped at InstaBox's limit of ${MAX_EXEC_SECONDS / 60} minutes`;
  return oomKilled ? 'the machine ran out of memory' : `exit code ${exitCode}`;
}

async function execOrThrow(box: Instabox, machine: string, cmd: string, cwd?: string) {
  const exit = await box.exec(machine, `${SHELL_SETUP}; ${cmd}`, cwd);
  if (exit.exitCode !== 0) throw new Error(`"${cmd}" failed on the machine: ${explain(exit)}`);
}

/** What a machine has: written after each sync, and again when its setup ran. */
interface MachineState {
  manifest: Manifest;
  /** Setup its files need that did not run yet: a kept machine may need it for a later command. */
  pending: string[];
}

const saveState = (box: Instabox, machine: string, state: MachineState) =>
  box.upload(machine, REMOTE_STATE, JSON.stringify(state));

/** The files of `manifest` that nothing changed on the machine, from what it has now. */
export function untouched(manifest: Manifest, present: string[], touched: string[]): Manifest {
  const kept = new Set(present);
  for (const path of touched) kept.delete(path);
  return Object.fromEntries(Object.entries(manifest).filter(([path]) => kept.has(path)));
}

/** What a kept machine has: an earlier command may have written or deleted files. */
async function readMachine(
  box: Instabox,
  machine: string,
  state: MachineState,
): Promise<MachineState> {
  const files =
    'find . \\( -name node_modules -o -path ./.git \\) -prune -o \\( -type f -o -type l \\)';
  await execOrThrow(
    box,
    machine,
    `${files} -printf '%P\\0' > ${REMOTE_PRESENT} && ${files} -cnewer ${REMOTE_STATE} -printf '%P\\0' > ${REMOTE_TOUCHED}`,
    REMOTE_REPO,
  );
  const [present = '', touched = ''] = await Promise.all(
    [REMOTE_PRESENT, REMOTE_TOUCHED].map(async (path) => (await box.readText(machine, path)) ?? ''),
  );
  return {
    ...state,
    manifest: untouched(state.manifest, present.split('\0'), touched.split('\0')),
  };
}

/** Makes the machine's copy of the repository the same as this checkout. */
async function syncTo(
  box: Instabox,
  machine: string,
  manifest: Manifest,
  { wasUsed = false } = {},
): Promise<MachineState> {
  const stored = await box.readText(machine, REMOTE_STATE);
  // Without a state every file is sent.
  const saved: MachineState = stored === null ? { manifest: {}, pending: [] } : JSON.parse(stored);
  const before = wasUsed && stored !== null ? await readMachine(box, machine, saved) : saved;
  const sync = planSync(manifest, before.manifest);
  const { changed, deleted } = sync;
  if (changed.length + deleted.length === 0) return before;
  const archive = run(['tar', '--null', '-T', '-', '-czf', '-'], changed.join('\0'));
  await Promise.all([
    box.upload(machine, REMOTE_FILES, new Blob([new Uint8Array(archive)])),
    box.upload(machine, REMOTE_DELETED, deleted.join('\0')),
  ]);
  await execOrThrow(
    box,
    machine,
    `mkdir -p ${REMOTE_REPO} && cd ${REMOTE_REPO} && xargs -0 -r rm -f -- < ${REMOTE_DELETED} && tar -xzf ${REMOTE_FILES}`,
  );
  const pending = [...new Set([...before.pending, ...setupAfter(sync)])];
  await saveState(box, machine, { manifest, pending });
  say(
    `sent ${changed.length} files (${(archive.length / 1e6).toFixed(1)} MB), deleted ${deleted.length}`,
  );
  return { manifest, pending };
}

async function runSetup(box: Instabox, machine: string, state: MachineState, due: string[]) {
  if (due.length === 0) return;
  for (const cmd of due) {
    await timed(cmd, () => execOrThrow(box, machine, cmd, REMOTE_REPO));
  }
  const pending = state.pending.filter((cmd) => !due.includes(cmd));
  await saveState(box, machine, { ...state, pending });
}

const randomId = () => crypto.randomUUID().slice(0, 8);

/** Makes an image and deletes the ones it replaces. False when another process is making one. */
async function makeImage(box: Instabox, manifest: Manifest): Promise<boolean> {
  // InstaBox refuses a second machine of the same name, so only one process makes an image.
  const machine = `${BUILDER_PREFIX}${BASE}`;
  const name = `${IMAGE_PREFIX}${BASE}-${randomId()}`;
  const currentId = async () => imagesOf(await box.snapshots(), BASE, Date.now()).current?.id;
  const before = await currentId();
  try {
    await timed('machine', () =>
      box.create({ name: machine, ...SIZE, deleteAfterSeconds: DELETE_AFTER_SECONDS }),
    );
  } catch (error) {
    if (error instanceof InstaboxError && error.code === 'operation_conflict') return false;
    await box.remove(machine);
    throw error;
  }
  try {
    // Another process finished one while this one waited for the name.
    if ((await currentId()) !== before) return false;
    const state = await timed('files', () => syncTo(box, machine, manifest));
    for (const cmd of IMAGE_SETUP) await timed('tools', () => execOrThrow(box, machine, cmd));
    await runSetup(box, machine, state, state.pending);
    // Some suites ask git about the repository they are in.
    await execOrThrow(
      box,
      machine,
      'git init -q && git add -A && git -c user.name=t -c user.email=t@localhost commit -qm base',
      REMOTE_REPO,
    );
    await timed('stop', () => box.stop(machine));
    await timed('save', () => box.saveSnapshot(machine, name));
    say(`the image ${name} is ready`);
  } finally {
    await box.remove(machine);
  }
  for (const old of imagesOf(await box.snapshots(), BASE, Date.now()).replaced) {
    await box.removeSnapshot(old.id);
    say(`deleted the image it replaces: ${old.name}`);
  }
  return true;
}

/** A process of its own, so the run neither waits for it nor ends it. */
function renewInBackground(): void {
  const log = join(mkdtempSync(join(tmpdir(), 'funny-image-')), 'log');
  const output = openSync(log, 'w');
  Bun.spawn([process.execPath, import.meta.path, 'image'], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', output, output],
  }).unref();
  closeSync(output);
  say(`the image is more than a week old: making a new one in the background (${log})`);
}

/** The image to start from. Only the very first run waits for one to be made. */
async function findImage(box: Instabox, manifest: Manifest): Promise<string> {
  const deadline = Date.now() + FIRST_IMAGE_WAIT_MS;
  while (Date.now() < deadline) {
    const { current, isOld } = imagesOf(await box.snapshots(), BASE, Date.now());
    if (current) {
      if (isOld) renewInBackground();
      return current.id;
    }
    enter('image');
    say('there is no image yet: making it takes about 3 minutes, once');
    if (!(await makeImage(box, manifest))) await Bun.sleep(15_000);
  }
  throw new Error('No image was ready in 15 minutes: run `bun scripts/remote-test.ts image`');
}

async function startMachine(
  box: Instabox,
  name: string,
  isKept: boolean,
  manifest: Manifest,
): Promise<void> {
  const start = async () => {
    const snapshotId = await findImage(box, manifest);
    enter('machine');
    await timed('machine', () =>
      box.create({
        ...{ name, snapshotId, ...SIZE },
        deleteAfterSeconds: DELETE_AFTER_SECONDS,
        autoSuspendAfterSeconds: isKept ? KEPT_IDLE_SECONDS : undefined,
      }),
    );
  };
  try {
    await start();
  } catch (error) {
    // A renewal deleted the image between the two requests: the new one is there.
    if (!(error instanceof InstaboxError && error.status === 404)) throw error;
    await start();
  }
}

/** Only saves time: a run goes on without it. */
async function readAhead(box: Instabox, machine: string): Promise<void> {
  try {
    await timed('disk', () => box.exec(machine, READ_AHEAD, REMOTE_REPO));
  } catch (error) {
    say(`could not read the disk ahead: ${String(error)}`);
  }
}

async function runRemotely(box: Instabox, options: Options, manifest: Manifest): Promise<number> {
  const machine = options.machine ?? `funny-test-${randomId()}`;
  const isKept = options.isKept || options.machine !== undefined;
  try {
    if (!options.machine) await startMachine(box, machine, isKept, manifest);
    enter('files');
    const [state] = await Promise.all([
      timed('files', () =>
        syncTo(box, machine, manifest, { wasUsed: options.machine !== undefined }),
      ),
      options.machine ? undefined : readAhead(box, machine),
    ]);
    const due = setupFor(options.command, state.pending);
    if (due.length > 0) enter('setup');
    await runSetup(box, machine, state, due);
    enter('tests');
    const exit = await timed('tests', () =>
      box.exec(machine, `${SHELL_SETUP}; ${options.command}`, REMOTE_REPO, (text) =>
        toLocalPaths(text, ROOT),
      ),
    );
    say(explain(exit));
    return exit.timedOut || exit.oomKilled ? NOT_RUN : exit.exitCode;
  } finally {
    if (isKept) say(`kept: --machine ${machine} to use it again, rm ${machine} to delete it`);
    else {
      enter('delete');
      await timed('delete', () => box.remove(machine));
    }
  }
}

async function main(): Promise<number> {
  const options = parseOptions(process.argv.slice(2));
  const apiKey = process.env.INSTABOX_API_KEY;
  if (!apiKey) throw new Error('Set INSTABOX_API_KEY to a key of InstaBox');
  // Ctrl+C cancels the work; the `finally` blocks still delete the machine.
  const stop = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => stop.abort(new Error(`Stopped by ${signal}`)));
  }
  const box = new Instabox(apiKey, stop.signal);
  if (options.action === 'rm') {
    await box.remove(machineName(options.machine));
    return 0;
  }
  const { manifest, skipped } = readCheckout();
  if (skipped.length > 0) say(`not sent, they look like credentials: ${skipped.join(', ')}`);
  if (options.action === 'image') {
    if (!(await makeImage(box, manifest))) say('another process is making the image');
    return 0;
  }
  return runRemotely(box, options, manifest);
}

if (import.meta.main) {
  try {
    process.exit(await main());
  } catch (error) {
    say(error instanceof Error ? error.message : String(error));
    process.exit(NOT_RUN);
  }
}
