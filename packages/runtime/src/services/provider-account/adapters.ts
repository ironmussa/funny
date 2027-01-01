/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * How each provider's CLI says who is signed in, signs out and signs in.
 * Links and codes are secrets of the attempt: they are never logged.
 */

import { homedir } from 'os';

import { CodexAppServer, killProcessTree } from '@funny/core/agents';
import { parseStoredJson } from '@funny/shared/json-validation';
import { buildChildEnv } from '@funny/shared/lib/child-env';
import type { ProviderAccount } from '@funny/shared/provider-account';
import { z } from 'zod';

import { log } from '../../lib/logger.js';
import { runCli, spawnCli, type AccountCli } from './cli.js';

type AccountRead = Omit<ProviderAccount, 'provider'>;

export interface SignInHandlers {
  prompt(prompt: { url: string; userCode?: string; needsCode: boolean }): void;
  done(result: { ok: true } | { ok: false; error: string }): void;
}

export interface SignInProcess {
  submitCode?(code: string): void;
  /** Ends the processes of the attempt. Safe to call more than once. */
  stop(): void;
}

export interface AccountAdapter {
  read(cli: AccountCli): Promise<AccountRead>;
  /** False when the CLI did not sign out. */
  signOut(cli: AccountCli): Promise<boolean>;
  signIn(cli: AccountCli, handlers: SignInHandlers): SignInProcess;
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, 'g');
const HTTPS_URL = /https:\/\/[^\s"'<>]+/;

interface TextSignInSpec {
  args: readonly string[];
  needsCode: boolean;
  /** The link, and the code for a device flow, once the output holds them. */
  parse(output: string): { url: string; userCode?: string } | null;
  /** What the CLI said about a failure, without links or codes. */
  failure(output: string): string | null;
}

/** A sign-in a CLI prints as text (Claude, Grok). */
function textSignIn(
  cli: AccountCli,
  spec: TextSignInSpec,
  handlers: SignInHandlers,
): SignInProcess {
  const child = spawnCli(cli, spec.args);
  // A detached child outlives the runner unless the runner ends it.
  const stop = () => killProcessTree(child);
  process.once('exit', stop);
  child.once('close', () => process.removeListener('exit', stop));
  let output = '';
  let prompted = false;
  const read = (chunk: Buffer) => {
    output = (output + String(chunk).replaceAll(ANSI, '')).slice(-16_384);
    if (prompted) return;
    const prompt = spec.parse(output);
    if (!prompt) return;
    prompted = true;
    handlers.prompt({ ...prompt, needsCode: spec.needsCode });
  };
  child.stdout.on('data', read);
  child.stderr.on('data', read);
  child.stdin.on('error', () => {});
  child.once('error', () => handlers.done({ ok: false, error: 'Could not start the sign-in.' }));
  child.once('close', (code) =>
    handlers.done(
      code === 0
        ? { ok: true }
        : { ok: false, error: spec.failure(output) ?? 'The sign-in did not complete.' },
    ),
  );
  return {
    submitCode: spec.needsCode ? (code) => child.stdin.write(`${code}\n`) : undefined,
    stop,
  };
}

const claudeStatusSchema = z.object({
  loggedIn: z.boolean(),
  authMethod: z.string().optional(),
  email: z.string().optional(),
  subscriptionType: z.string().nullish(),
});

/** `authMethod` of a credential that is not a session the CLI can sign out of. */
const CLAUDE_KEY_METHODS = new Set(['api_key', 'api_key_helper', 'oauth_token', 'third_party']);

export const claudeAdapter: AccountAdapter = {
  async read(cli) {
    const { code, stdout } = await runCli(cli, ['auth', 'status']);
    const parsed = parseStoredJson(claudeStatusSchema, stdout, 'claude auth status');
    const status = parsed.ok ? parsed.value : null;
    if (!status) return { state: code === 1 ? 'signed-out' : 'unknown' };
    if (!status.loggedIn) return { state: 'signed-out' };
    if (status.authMethod && CLAUDE_KEY_METHODS.has(status.authMethod)) {
      return { state: 'configured' };
    }
    return {
      state: 'signed-in',
      email: status.email,
      plan: status.subscriptionType ?? undefined,
    };
  },
  async signOut(cli) {
    return (await runCli(cli, ['auth', 'logout'])).code === 0;
  },
  signIn(cli, handlers) {
    return textSignIn(
      cli,
      {
        args: ['auth', 'login'],
        needsCode: true,
        parse: (output) => {
          // The whole line has arrived only once something follows it.
          const url = output.match(new RegExp(`${HTTPS_URL.source}(?=\\s)`))?.[0];
          return url ? { url } : null;
        },
        failure: (output) => output.match(/Couldn't log in: ([^\r\n]+)/)?.[1] ?? null,
      },
      handlers,
    );
  },
};

/** Grok 1.0 prints, on stderr: the link, then "Confirm this code in your browser:" and the code. */
function parseGrokDevicePrompt(output: string): { url: string; userCode: string } | null {
  const url = output.match(new RegExp(`${HTTPS_URL.source}(?=\\s)`))?.[0];
  const userCode = output.match(/code in your browser:\s+([A-Z0-9]{4}(?:-[A-Z0-9]{4})+)\s/)?.[1];
  return url && userCode ? { url, userCode } : null;
}

/** Whether a signed-in `grok` session exists, asked over ACP by the caller. */
export type GrokProbe = (cli: AccountCli) => Promise<'signed-in' | 'signed-out' | 'unknown'>;

export function createGrokAdapter(probe: GrokProbe): AccountAdapter {
  return {
    async read(cli) {
      return { state: await probe(cli) };
    },
    async signOut(cli) {
      return (await runCli(cli, ['logout'])).code === 0;
    },
    signIn(cli, handlers) {
      return textSignIn(
        cli,
        {
          args: ['login', '--device-auth'],
          needsCode: false,
          parse: parseGrokDevicePrompt,
          failure: (output) => output.match(/^(?:Error|error): ([^\r\n]+)/m)?.[1] ?? null,
        },
        handlers,
      );
    },
  };
}

const codexAccountSchema = z.object({
  account: z
    .object({
      type: z.string(),
      email: z.string().nullish(),
      planType: z.string().nullish(),
    })
    .nullable(),
});

const codexDeviceLoginSchema = z.object({
  loginId: z.string(),
  userCode: z.string(),
  verificationUrl: z.string(),
});

const codexCompletedSchema = z.object({
  success: z.boolean(),
  loginId: z.string().nullish(),
  error: z.string().nullish(),
});

function codexServer(cli: AccountCli, signal: AbortSignal): CodexAppServer {
  return new CodexAppServer({
    cwd: homedir(),
    env: buildChildEnv(cli.env),
    signal,
    executable: { path: cli.path, args: cli.args },
  });
}

/** One request on a server of its own, closed afterwards. */
async function askCodex<T>(
  cli: AccountCli,
  method: string,
  params: Record<string, boolean>,
  schema: z.ZodType<T>,
): Promise<T | null> {
  const controller = new AbortController();
  const server = codexServer(cli, controller.signal);
  try {
    await server.initialize();
    return await server.request(method, params, schema, 15_000);
  } catch (error) {
    log.warn('Codex account request failed', {
      namespace: 'provider-account',
      method,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  } finally {
    server.close();
  }
}

export const codexAdapter: AccountAdapter = {
  async read(cli) {
    const answer = await askCodex(cli, 'account/read', { refreshToken: false }, codexAccountSchema);
    if (!answer) return { state: 'unknown' };
    const { account } = answer;
    if (!account) return { state: 'signed-out' };
    if (account.type !== 'chatgpt') return { state: 'configured' };
    return {
      state: 'signed-in',
      email: account.email ?? undefined,
      plan: account.planType ?? undefined,
    };
  },
  async signOut(cli) {
    return (await askCodex(cli, 'account/logout', {}, z.unknown())) !== null;
  },
  signIn(cli, handlers) {
    const controller = new AbortController();
    const server = codexServer(cli, controller.signal);
    let stopped = false;
    const stop = () => {
      stopped = true;
      server.close();
    };
    const fail = (error: string) => {
      if (!stopped) handlers.done({ ok: false, error });
    };
    let loginId: string | undefined;
    server.subscribe((event) => {
      if (event.method === 'connection/error') return fail('Codex stopped during the sign-in.');
      if (event.method !== 'account/login/completed') return;
      const result = codexCompletedSchema.safeParse(event.params);
      if (!result.success) return;
      if (result.data.loginId && loginId && result.data.loginId !== loginId) return;
      if (result.data.success) handlers.done({ ok: true });
      else fail(result.data.error ?? 'The sign-in did not complete.');
    });
    void (async () => {
      try {
        await server.initialize();
        const login = await server.request(
          'account/login/start',
          { type: 'chatgptDeviceCode' },
          codexDeviceLoginSchema,
        );
        loginId = login.loginId;
        handlers.prompt({
          url: login.verificationUrl,
          userCode: login.userCode,
          needsCode: false,
        });
      } catch (error) {
        fail(error instanceof Error ? error.message : 'Could not start the sign-in.');
      }
    })();
    return { stop };
  },
};
