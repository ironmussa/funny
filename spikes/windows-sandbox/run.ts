/**
 * Trial of a Windows sandbox on InstaBox (openspec sandbox-desktop-variants,
 * design D7, task 5.1). Answers five questions the documentation does not, on a
 * machine it creates and deletes:
 *
 *   1. the runner starts with Bun, connects and stays connected
 *   2. a program reaches the interactive desktop, and agent-desktop sees it
 *   3. Bun, git and Git Bash agree on one checkout directory
 *   4. Claude Code runs there, and its Bash tool works
 *   5. a snapshot starts a second machine where 1 and 2 still hold, and how fast
 *
 *   cd spikes/windows-sandbox && bun install
 *   INSTABOX_API_KEY=… bun run.ts --yes
 *
 * It costs money (about 0.20 USD an hour for each machine, Pro plan). Without
 * `--yes` it only says what it would do. The key is read from the environment,
 * sent to InstaBox only, and never printed. Question 4 needs a Claude
 * credential: name the variable that holds it with
 * `--claude-credential ANTHROPIC_API_KEY` (or CLAUDE_CODE_OAUTH_TOKEN); it is
 * then sent to the trial's machine. Without it only the version is checked.
 *
 * `--machine <id>` uses a Windows machine that is already on, and leaves it.
 * The machines and the snapshot are deleted at the end, on Ctrl+C, and on a
 * failure; InstaBox also deletes each machine by itself after two hours.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { z } from 'zod';

const API = 'https://api.instabox.sh';
const REPO = 'https://github.com/ironmussa/funny.git';
/** The safety net when this process dies without cleaning up. */
const DELETE_AFTER_SECONDS = 7_200;
const MAX_EXEC_SECONDS = 600;
const POLL_MS = 3_000;
const CLAUDE_VARIABLES = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'];
/** The trial's folder on the machine, as Git Bash and as Windows name it. */
const DIR = '/c/funny-trial';
const WIN_DIR = 'C:\\funny-trial';
const CHECKOUT = 'C:/funny-trial/funny';

const execSchema = z.object({
  stdout: z.string().default(''),
  stderr: z.string().default(''),
  exitCode: z.number().nullable().default(null),
});
const machineSchema = z.object({
  state: z.string(),
  runtime: z.object({ ready: z.boolean().optional() }).nullish(),
  storage: z.object({ synced: z.boolean().optional() }).nullish(),
  lastError: z.object({ message: z.string().optional() }).nullish(),
});
const createdSchema = z.object({ machineId: z.string() });
const snapshotSchema = z.object({ id: z.string(), status: z.string().optional() });
const guestSchema = z.object({ ok: z.boolean() }).loose();

type Outcome = { ok: boolean; detail: unknown };
type Step = Outcome & { seconds: number };
type Method = 'GET' | 'POST' | 'DELETE';
type RequestBody = Readonly<Record<string, string | number | boolean>>;

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};
const say = (line: string) => process.stdout.write(`${redact(line)}\n`);

const secrets: string[] = [];
const redact = (text: string) =>
  secrets.reduce((clean, secret) => clean.replaceAll(secret, '[secret]'), text);

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const base64 = (text: string, encoding: BufferEncoding = 'utf8') =>
  Buffer.from(text, encoding).toString('base64');

/** InstaBox's API, with what was created so it can all be deleted. */
class InstaBox {
  private readonly created: string[] = [];

  constructor(
    private readonly key: string,
    private readonly base: string,
  ) {}

  private async call(method: Method, path: string, body?: RequestBody, confirm?: string) {
    const headers = new Headers({ 'X-API-Key': this.key, 'Content-Type': 'application/json' });
    if (method !== 'GET') headers.set('Idempotency-Key', randomUUID());
    if (confirm) headers.set('X-Confirm-Delete', confirm);
    const response = await fetch(`${this.base}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout((MAX_EXEC_SECONDS + 30) * 1000),
    });
    const text = await response.text();
    if (!response.ok)
      throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 600)}`);
    const parsed: unknown = text ? JSON.parse(text) : {};
    return parsed;
  }

  async create(source: { templateId: string } | { snapshotId: string }): Promise<string> {
    // Two machines may not share a name.
    const name = `funny-windows-trial-${randomUUID().slice(0, 8)}`;
    const body = { name, deleteAfterSeconds: DELETE_AFTER_SECONDS };
    const reply = await this.call('POST', '/v1/machines', { ...body, ...source });
    const { machineId } = createdSchema.parse(reply);
    this.created.push(`/v1/machines/${machineId}`);
    return machineId;
  }

  async machine(id: string) {
    return machineSchema.parse(await this.call('GET', `/v1/machines/${id}`));
  }

  /**
   * InstaBox turns off Git Bash's translation of `/c/…` arguments for a command
   * it runs, so git would clone into `C:\\c\\…`. A shell of the user's has it on.
   */
  async exec(id: string, cmd: string, timeoutSeconds = 120) {
    const body = { cmd: `unset MSYS2_ARG_CONV_EXCL; ${cmd}`, timeoutSeconds, noHistory: true };
    return execSchema.parse(await this.call('POST', `/v1/machines/${id}/exec`, body));
  }

  async stop(id: string) {
    await this.call('POST', `/v1/machines/${id}/stop`, {});
  }

  async snapshot(id: string): Promise<string> {
    const name = `funny-windows-trial-${randomUUID().slice(0, 8)}`;
    const reply = await this.call('POST', `/v1/machines/${id}/snapshots`, { name });
    const snapshot = snapshotSchema.parse(reply);
    this.created.push(`/v1/snapshots/${snapshot.id}`);
    return snapshot.id;
  }

  async snapshotStatus(id: string) {
    return snapshotSchema.parse(await this.call('GET', `/v1/snapshots/${id}`)).status;
  }

  /** Deletes everything this run made, newest first; says what is left when a delete fails. */
  async cleanUp() {
    for (const path of this.created.splice(0).reverse()) {
      const id = path.split('/').at(-1);
      try {
        await this.call('DELETE', path, undefined, id);
        say(`deleted ${path}`);
      } catch (error) {
        say(`NOT DELETED, do it in the dashboard: ${path} (${String(error)})`);
      }
    }
  }
}

async function until(what: string, limitMs: number, ready: () => Promise<boolean>) {
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline) {
    if (await ready()) return;
    await sleep(POLL_MS);
  }
  throw new Error(`${what} took more than ${limitMs / 1000} s`);
}

const waitRunning = (box: InstaBox, id: string) =>
  until('the machine start', 15 * 60_000, async () => {
    const { state, runtime, lastError } = await box.machine(id);
    if (state === 'error') throw new Error(`the machine failed: ${lastError?.message ?? ''}`);
    return state === 'running' && runtime?.ready !== false;
  });

/** Runs a command that must succeed. */
async function must(box: InstaBox, id: string, cmd: string, timeoutSeconds?: number) {
  const done = await box.exec(id, cmd, timeoutSeconds);
  if (done.exitCode !== 0) {
    throw new Error(`exit ${done.exitCode}: ${(done.stderr || done.stdout).slice(-1500)}`);
  }
  return done.stdout.trim();
}

/** PowerShell without quoting trouble: the script travels encoded. */
const powershell = (script: string) =>
  `powershell -NoProfile -EncodedCommand ${base64(script, 'utf16le')}`;

/** Bun's Windows path on the machine, for a task that has no shell of the user's. */
const BUN = '"$(cat /c/funny-trial/bun-path)"';

/**
 * Starts a check in the session of the signed-in desktop. A program started by
 * `exec` runs in the background, where Windows shows no windows.
 */
async function onDesktop(box: InstaBox, id: string, check: string, out: string) {
  const bun = (await must(box, id, `cygpath -w ${BUN}`)).trim();
  const command = `"${bun}" "${WIN_DIR}\\guest.ts" ${check} "${CHECKOUT}" "${out}"`;
  const script = `${WIN_DIR}\\${check}.cmd`;
  await must(
    box,
    id,
    `echo ${base64(`@echo off\r\n${command}\r\n`)} | base64 -d > ${DIR}/${check}.cmd`,
  );
  const task = `funny-trial-${check}`;
  await must(
    box,
    id,
    powershell(
      [
        "$ErrorActionPreference = 'Stop'",
        `$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument '/c "${script}"'`,
        '$who = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name',
        '$principal = New-ScheduledTaskPrincipal -UserId $who -LogonType Interactive -RunLevel Highest',
        `Register-ScheduledTask -TaskName '${task}' -Action $action -Principal $principal -Force | Out-Null`,
        `Start-ScheduledTask -TaskName '${task}'`,
      ].join('\n'),
    ),
  );
}

/** Runs one of guest.ts's checks and reads the result it writes. */
async function guest(
  box: InstaBox,
  id: string,
  check: string,
  where: 'exec' | 'desktop',
  limitMs = 5 * 60_000,
) {
  const name = `${check}-${where}-${randomUUID().slice(0, 6)}.json`;
  const out = `C:/funny-trial/${name}`;
  if (where === 'desktop') await onDesktop(box, id, check, out);
  else await must(box, id, `${BUN} C:/funny-trial/guest.ts ${check} ${CHECKOUT} ${out}`, 400);
  let text = '';
  await until(`the ${check} check`, limitMs, async () => {
    text = (await box.exec(id, `cat ${DIR}/${name} 2>/dev/null || true`)).stdout.trim();
    return text.endsWith('}');
  });
  return guestSchema.parse(JSON.parse(text));
}

async function upload(box: InstaBox, id: string) {
  const text = base64(readFileSync(join(import.meta.dir, 'guest.ts'), 'utf8'));
  await must(box, id, `mkdir -p ${DIR} && : > ${DIR}/guest.b64`);
  // Windows limits the length of a command line.
  for (let at = 0; at < text.length; at += 6_000) {
    await must(box, id, `printf %s '${text.slice(at, at + 6_000)}' >> ${DIR}/guest.b64`);
  }
  await must(box, id, `base64 -d ${DIR}/guest.b64 > ${DIR}/guest.ts`);
}

const describeMachine = (box: InstaBox, id: string) =>
  must(
    box,
    id,
    'uname -a; whoami; echo "home $HOME"; for t in git bun node python; do printf "%s: " $t; command -v $t || echo none; done; git --version; df -h /c | tail -1',
  );

async function installBun(box: InstaBox, id: string) {
  const install = powershell(
    '$ProgressPreference = "SilentlyContinue"; iex "& {$(irm https://bun.sh/install.ps1)} -Version 1.5.0"',
  );
  const found = `B="$(command -v bun || true)"; [ -n "$B" ] || B="$(cygpath "$USERPROFILE")/.bun/bin/bun.exe"`;
  await must(box, id, `command -v bun >/dev/null || ${install}`, 300);
  return must(box, id, `${found}; echo "$B" > ${DIR}/bun-path; "$B" --version`);
}

/** agent-desktop needs it and Windows Server does not bring it: without it, exit 127 and no message. */
const installVisualCpp = (box: InstaBox, id: string) =>
  must(
    box,
    id,
    `curl -fsSL -o ${DIR}/vc.exe https://aka.ms/vs/17/release/vc_redist.x64.exe && MSYS2_ARG_CONV_EXCL='*' ${DIR}/vc.exe /install /quiet /norestart && ls /c/Windows/System32/vcruntime140.dll`,
    300,
  );

async function installFunny(box: InstaBox, id: string, ref: string) {
  const checkout = `${DIR}/funny`;
  await must(
    box,
    id,
    `git config --global core.longpaths true; git clone -q --depth 1 --branch '${ref}' ${REPO} ${checkout}`,
    MAX_EXEC_SECONDS,
  );
  await must(
    box,
    id,
    `cd ${checkout} && ${BUN} install --frozen-lockfile > ${DIR}/install.log 2>&1 || { tail -c 1500 ${DIR}/install.log >&2; exit 1; }`,
    MAX_EXEC_SECONDS,
  );
  return must(box, id, `git -C ${checkout} rev-parse HEAD`);
}

/** Question 3, as the machine is and with `/home` of Git Bash mounted on `C:\home`. */
async function checkPaths(box: InstaBox, id: string) {
  const fromBun = await guest(box, id, 'paths', 'exec');
  const look = async () =>
    (
      await box.exec(
        id,
        'cygpath -w /home; cat /home/funny-trial/project/from-bun.txt 2>&1; git -C /home/funny-trial/project status --porcelain -uall 2>&1',
      )
    ).stdout.trim();
  const plain = await look();
  await must(
    box,
    id,
    `grep -q "^C:/home " /etc/fstab || echo "C:/home /home none binary,posix=0,noacl,user 0 0" >> /etc/fstab`,
  );
  const mounted = await look();
  const agrees = (text: string) => /^bun$/m.test(text);
  return {
    ok: agrees(plain) || agrees(mounted),
    detail: { fromBun, gitBash: plain, gitBashWithMount: mounted, needsMount: !agrees(plain) },
  };
}

/** Question 4. The credential goes with the one command that needs it. */
async function checkClaude(box: InstaBox, id: string, variable: string | undefined) {
  const prefix = `${DIR}/claude-code`;
  const installed = await must(
    box,
    id,
    `cd ${DIR}/funny && PATH="$(dirname ${BUN}):$PATH" sh scripts/install-claude-code.sh ${prefix}`,
    MAX_EXEC_SECONDS,
  );
  const credential = variable ? process.env[variable] : undefined;
  if (!variable || !credential) {
    return { ok: false, detail: { installed, turn: 'not run: no --claude-credential' } };
  }
  const work = `${DIR}/claude-work`;
  const prompt =
    'Use the Bash tool to run exactly: echo funny-$((40+2)) > bash.txt . Then use the Write tool to create write.txt with the text ok.';
  const turn = await box.exec(
    id,
    `mkdir -p ${work} && cd ${work} && echo ${base64(prompt)} | base64 -d | ${variable}="$(echo ${base64(credential)} | base64 -d)" ${prefix}/node_modules/.bin/claude -p --model haiku --allowedTools "Bash,Write"`,
    300,
  );
  const files = (await box.exec(id, `cat ${work}/bash.txt ${work}/write.txt 2>&1`)).stdout;
  const ok = files.includes('funny-42') && files.includes('ok');
  return { ok, detail: { installed, files, answer: `${turn.stdout}${turn.stderr}`.slice(-1200) } };
}

/** Question 5: the template way, a second machine from a snapshot of the first. */
async function checkSnapshot(box: InstaBox, id: string) {
  const timings = new Map<string, number>();
  const timed = async <T>(name: string, work: () => Promise<T>) => {
    const began = Date.now();
    const value = await work();
    timings.set(name, Math.round((Date.now() - began) / 1000));
    return value;
  };
  await timed('stop', async () => {
    await box.stop(id);
    await until('the stop', 10 * 60_000, async () => {
      const machine = await box.machine(id);
      return machine.state === 'stopped' && machine.storage?.synced !== false;
    });
  });
  const snapshot = await timed('save', async () => {
    const saving = await box.snapshot(id);
    await until('the snapshot', 30 * 60_000, async () => {
      const status = await box.snapshotStatus(saving);
      if (status === 'failed') throw new Error('InstaBox could not save the snapshot');
      return status === 'ready';
    });
    return saving;
  });
  const second = await timed('start', async () => {
    const machine = await box.create({ snapshotId: snapshot });
    await waitRunning(box, machine);
    return machine;
  });
  const desktop = await timed('desktop', () => guest(box, second, 'desktop', 'desktop'));
  const runner = await guest(box, second, 'runner', 'desktop', 8 * 60_000);
  return {
    ok: desktop.ok && runner.ok,
    detail: { seconds: Object.fromEntries(timings), desktop, runner },
  };
}

/** Runs one step; a failure is a result, not the end of the trial. */
async function step(
  results: Map<string, Step>,
  name: string,
  work: () => Promise<Outcome>,
): Promise<boolean> {
  say(`… ${name}`);
  const began = Date.now();
  let outcome: Outcome;
  try {
    outcome = await work();
  } catch (error) {
    outcome = { ok: false, detail: String(error) };
  }
  const seconds = Math.round((Date.now() - began) / 1000);
  results.set(name, { ...outcome, seconds });
  say(`${outcome.ok ? '✓' : '✗'} ${name} (${seconds} s)`);
  return outcome.ok;
}

const plain = async (work: Promise<string>) => ({ ok: true, detail: await work });
const asked = async (work: ReturnType<typeof guest>) => {
  const { ok, ...detail } = await work;
  return { ok, detail };
};

async function trial(box: InstaBox, results: Map<string, Step>) {
  let id = '';
  const started = await step(results, 'start from the windows template', async () => {
    id = option('--machine') ?? (await box.create({ templateId: 'windows' }));
    await waitRunning(box, id);
    return plain(describeMachine(box, id));
  });
  if (!started) return;
  const ready = await step(results, 'install Bun and funny', async () => {
    await upload(box, id);
    await installVisualCpp(box, id);
    const bun = await installBun(box, id);
    const commit = await installFunny(box, id, option('--ref') ?? 'master');
    return { ok: true, detail: { bun, commit } };
  });
  if (!ready) return;
  await step(results, '3. one checkout path', () => checkPaths(box, id));
  await step(results, '2. desktop, from exec (only to compare)', async () => ({
    ok: true,
    detail: await guest(box, id, 'desktop', 'exec'),
  }));
  await step(results, '2. desktop, from a task of the signed-in user', () =>
    asked(guest(box, id, 'desktop', 'desktop')),
  );
  await step(results, '1. runner connects and stays', () =>
    asked(guest(box, id, 'runner', 'desktop', 8 * 60_000)),
  );
  await step(results, '4. Claude Code', () => checkClaude(box, id, option('--claude-credential')));
  await step(results, '5. second machine from a snapshot', () => checkSnapshot(box, id));
}

/** The results as they go into design.md. */
function report(results: Map<string, Step>): string {
  const lines = ['# Windows sandbox trial', '', `Run at ${new Date().toISOString()}.`, ''];
  for (const [name, { ok, seconds, detail }] of results) {
    lines.push(`## ${ok ? 'PASS' : 'FAIL'} · ${name} (${seconds} s)`, '');
    lines.push('```', JSON.stringify(detail, null, 2).replaceAll('\\n', '\n'), '```', '');
  }
  return redact(lines.join('\n'));
}

/** A fake API for a test of this script; the key goes nowhere but InstaBox or this machine. */
function apiBase(): string {
  const base = option('--api') ?? API;
  const { hostname } = new URL(base);
  if (base !== API && hostname !== '127.0.0.1') throw new Error('--api only takes 127.0.0.1');
  return base;
}

async function main(): Promise<number> {
  const variable = option('--claude-credential');
  if (variable && !CLAUDE_VARIABLES.includes(variable)) {
    say(`--claude-credential takes the NAME of a variable: ${CLAUDE_VARIABLES.join(' or ')}`);
    return 2;
  }
  if (!args.includes('--yes')) {
    say('This creates two InstaBox Windows machines, one after the other, and a snapshot,');
    say('and deletes them. Expect 30 to 60 minutes and less than 0.50 USD. Run it with --yes.');
    return 2;
  }
  const key = process.env.INSTABOX_API_KEY?.trim();
  if (!key) {
    say(
      'Set INSTABOX_API_KEY in your own terminal (scopes: machines and images, read, write, delete).',
    );
    return 2;
  }
  secrets.push(key);
  const credential = variable ? process.env[variable] : undefined;
  if (credential) secrets.push(credential, base64(credential));

  const box = new InstaBox(key, apiBase());
  const results = new Map<string, Step>();
  const out = option('--out') ?? join(tmpdir(), 'windows-trial-results.md');
  const save = () => writeFileSync(out, report(results));
  let stopping = false;
  process.on('SIGINT', () => {
    // A second Ctrl+C must not end the process before the first one has deleted everything.
    if (stopping) return;
    stopping = true;
    say('stopping: deleting what was created');
    save();
    void box.cleanUp().finally(() => process.exit(130));
  });
  try {
    await trial(box, results);
  } finally {
    save();
    // After Ctrl+C the handler deletes, and ends the process.
    if (stopping) await new Promise(() => {});
    await box.cleanUp();
  }
  say(`results: ${out}`);
  return [...results.values()].every((result) => result.ok) ? 0 : 1;
}

process.exit(await main());
