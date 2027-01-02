import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { isSignInOver, type SignInAttempt } from '@funny/shared/provider-account';

import { log } from '../../lib/logger.js';
import {
  createGrokAdapter,
  claudeAdapter,
  codexAdapter,
} from '../../services/provider-account/adapters.js';
import { nextSignInState } from '../../services/provider-account/attempt-state.js';
import {
  createProviderAccountService,
  type AccountTarget,
} from '../../services/provider-account/service.js';
import { resetServices, setServices } from '../../services/service-registry.js';

const FIXTURE = join(import.meta.dir, '../fixtures/fake-account-cli.mjs');
const ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_AUTH_TOKEN',
  'OPENAI_API_KEY',
  'CODEX_API_KEY',
  'XAI_API_KEY',
];

let dir: string;
let savedEnv: Record<string, string | undefined>;

function service(ttlMs?: number) {
  return createProviderAccountService({
    ttlMs,
    command: (provider) => ({ path: process.execPath, args: [FIXTURE, provider, dir] }),
    adapters: {
      claude: claudeAdapter,
      codex: codexAdapter,
      grok: createGrokAdapter(async () =>
        existsSync(join(dir, 'grok.session')) ? 'signed-in' : 'signed-out',
      ),
    },
  });
}

const target = (provider: AccountTarget['provider'], profileId?: string): AccountTarget => ({
  userId: 'u1',
  provider,
  profileId,
});

async function until(
  read: () => SignInAttempt | null,
  done: (attempt: SignInAttempt) => boolean,
): Promise<SignInAttempt> {
  for (let i = 0; i < 250; i++) {
    const attempt = read();
    if (attempt && done(attempt)) return attempt;
    await Bun.sleep(20);
  }
  throw new Error(`attempt stayed ${read()?.state}`);
}

const over = (attempt: SignInAttempt) => isSignInOver(attempt.state);
const prompted = (attempt: SignInAttempt) => attempt.state === 'awaiting_user';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'funny-account-'));
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
});

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(dir, { recursive: true, force: true });
  resetServices();
});

describe('sign-in attempt states', () => {
  test('an attempt that is over accepts nothing', () => {
    for (const state of ['succeeded', 'failed', 'cancelled', 'expired'] as const) {
      for (const event of [
        'prompted',
        'code_submitted',
        'succeeded',
        'failed',
        'cancel',
      ] as const) {
        expect(nextSignInState(state, event)).toBeNull();
      }
    }
    expect(nextSignInState('starting', 'code_submitted')).toBeNull();
    expect(nextSignInState('awaiting_user', 'code_submitted')).toBe('verifying');
  });
});

describe('Claude account', () => {
  test('signs in with the code the page gives back, then signs out', async () => {
    const accounts = service();
    const claude = target('claude');
    const status = async () => (await accounts.status(claude))._unsafeUnwrap();
    expect(await status()).toEqual({ provider: 'claude', state: 'signed-out' });

    (await accounts.startSignIn(claude))._unsafeUnwrap();
    const waiting = await until(() => accounts.signIn(claude), prompted);
    expect(waiting).toMatchObject({
      url: 'https://claude.example/oauth?state=abc',
      needsCode: true,
    });

    (await accounts.submitCode(claude, ' good-code '))._unsafeUnwrap();
    const ended = await until(() => accounts.signIn(claude), over);
    expect(ended.state).toBe('succeeded');
    expect(ended.url).toBeUndefined();
    expect(await status()).toEqual({
      provider: 'claude',
      state: 'signed-in',
      email: 'a@example.com',
      plan: 'max',
    });

    expect((await accounts.signOut(claude))._unsafeUnwrap().state).toBe('signed-out');
  });

  test('a rejected code fails the attempt, and no log carries it', async () => {
    const logged: unknown[] = [];
    const spies = (['info', 'warn', 'error', 'debug'] as const).map((level) =>
      spyOn(log, level).mockImplementation((...args: unknown[]) => {
        logged.push(args);
        return log;
      }),
    );
    const accounts = service();
    const claude = target('claude');
    (await accounts.startSignIn(claude))._unsafeUnwrap();
    await until(() => accounts.signIn(claude), prompted);
    (await accounts.submitCode(claude, 'secret-wrong-code'))._unsafeUnwrap();
    const ended = await until(() => accounts.signIn(claude), over);
    for (const spy of spies) spy.mockRestore();

    expect(ended).toMatchObject({ state: 'failed', error: "That code wasn't accepted." });
    const text = JSON.stringify(logged);
    expect(text).toContain('failed');
    expect(text).not.toContain('secret-wrong-code');
    expect(text).not.toContain('claude.example');
  });

  test('an API key on the runner reads as configured', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-fake';
    const status = await service().status(target('claude'));
    expect(status._unsafeUnwrap().state).toBe('configured');
  });

  test('a profile runs in the stored directory, and an unknown one runs nothing', async () => {
    const work = join(dir, 'work');
    mkdirSync(work);
    writeFileSync(join(dir, 'claude.session'), '');
    writeFileSync(join(work, 'claude.session'), '');
    setServices({
      agentProfiles: {
        resolveProfile: async (id: string) =>
          id === 'p1'
            ? { profile: { id }, env: { CLAUDE_CONFIG_DIR: work } }
            : { profile: null, env: {} },
      },
    } as never);
    const accounts = service();

    expect((await accounts.signOut(target('claude', 'p1')))._unsafeUnwrap().state).toBe(
      'signed-out',
    );
    // The default account keeps its session.
    expect(existsSync(join(dir, 'claude.session'))).toBe(true);
    expect(readFileSync(join(dir, 'calls'), 'utf8')).toContain(`claude auth logout ${work}`);

    const unknown = await accounts.signOut(target('claude', '/etc'));
    expect(unknown._unsafeUnwrapErr().type).toBe('NOT_FOUND');
    expect(existsSync(join(dir, 'claude.session'))).toBe(true);
  });
});

describe.each([
  ['codex', 'https://auth.example/device', 'WXYZ-9876'],
  ['grok', 'https://accounts.example/oauth2/device?user_code=ABCD-1234', 'ABCD-1234'],
] as const)('%s device sign-in', (provider, url, userCode) => {
  test('shows the link and code, succeeds once approved, then signs out', async () => {
    const accounts = service();
    const who = target(provider);
    expect((await accounts.status(who))._unsafeUnwrap().state).toBe('signed-out');

    (await accounts.startSignIn(who))._unsafeUnwrap();
    const waiting = await until(() => accounts.signIn(who), prompted);
    expect(waiting).toMatchObject({ url, userCode, needsCode: false });

    writeFileSync(join(dir, 'approve'), '');
    expect((await until(() => accounts.signIn(who), over)).state).toBe('succeeded');
    expect((await accounts.status(who))._unsafeUnwrap().state).toBe('signed-in');
    expect((await accounts.signOut(who))._unsafeUnwrap().state).toBe('signed-out');
  });

  test('a cancelled, replaced or expired attempt ends', async () => {
    const accounts = service();
    const who = target(provider);
    const first = (await accounts.startSignIn(who))._unsafeUnwrap();
    await until(() => accounts.signIn(who), prompted);
    const second = (await accounts.startSignIn(who))._unsafeUnwrap();
    expect(second.id).not.toBe(first.id);
    accounts.cancelSignIn(who);
    expect(accounts.signIn(who)).toMatchObject({ id: second.id, state: 'cancelled' });

    const brief = service(30);
    (await brief.startSignIn(who))._unsafeUnwrap();
    expect((await until(() => brief.signIn(who), over)).state).toBe('expired');
  });
});

test('cancelling ends the processes the CLI started too', async () => {
  const accounts = service();
  const who = target('grok');
  (await accounts.startSignIn(who))._unsafeUnwrap();
  await until(() => accounts.signIn(who), prompted);
  const pid = Number(readFileSync(join(dir, 'native.pid'), 'utf8'));
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  expect(alive()).toBe(true);

  accounts.cancelSignIn(who);
  for (let i = 0; i < 100 && alive(); i++) await Bun.sleep(20);
  const stillAlive = alive();
  if (stillAlive) process.kill(pid, 'SIGKILL');
  expect(stillAlive).toBe(false);
});
