/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * Accounts of Claude, Codex and Grok on this runner (openspec
 * `provider-account-login`). Attempts live in memory: a restart drops them. A
 * link, a one-time code and a pasted code are never stored or logged.
 */

import { randomUUID } from 'crypto';

import { discoverAcpModels } from '@funny/core/agents';
import { badRequest, conflict, internal, notFound, type DomainError } from '@funny/shared/errors';
import {
  isSignInOver,
  type AccountProvider,
  type ProviderAccount,
  type SignInAttempt,
} from '@funny/shared/provider-account';
import { grokManifest } from '@funny/shared/provider-manifests';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { resolveClaudeProfileRouteOptions } from '../../utils/agent-profile-options.js';
import { claudeProfileEnv } from '../../utils/claude-profile-paths.js';
import { hasEnvCredential, providerBinary } from '../provider-setup.js';
import { getServices } from '../service-registry.js';
import {
  claudeAdapter,
  codexAdapter,
  createGrokAdapter,
  type AccountAdapter,
  type GrokProbe,
  type SignInProcess,
} from './adapters.js';
import { nextSignInState, type SignInEvent } from './attempt-state.js';
import type { AccountCli } from './cli.js';

const SIGN_IN_TTL_MS = 15 * 60_000;

const probeGrok: GrokProbe = async () => {
  // A session wins over XAI_API_KEY, so the key is left out to see the session.
  const result = await discoverAcpModels(grokManifest, { env: { XAI_API_KEY: undefined } });
  if (result.ok || result.reason === 'no_models') return 'signed-in';
  return result.reason === 'auth_required' ? 'signed-out' : 'unknown';
};

export interface AccountTarget {
  userId: string;
  provider: AccountProvider;
  /** Claude only: an agent execution profile of the user. */
  profileId?: string;
  /** Claude only, without `profileId`: the account this project's agents run with. */
  projectId?: string;
  /** The user stored an API key for the provider in funny. */
  hasStoredKey?: boolean;
}

interface Attempt {
  view: SignInAttempt;
  process?: SignInProcess;
  timer?: ReturnType<typeof setTimeout>;
}

export interface AccountServiceOptions {
  adapters?: Record<AccountProvider, AccountAdapter>;
  /** The provider's CLI, or null when it is not installed. */
  command?: (provider: AccountProvider) => AccountCli | null;
  ttlMs?: number;
}

export function createProviderAccountService(options: AccountServiceOptions = {}) {
  const adapters = options.adapters ?? {
    claude: claudeAdapter,
    codex: codexAdapter,
    grok: createGrokAdapter(probeGrok),
  };
  const command =
    options.command ??
    ((provider: AccountProvider) => {
      const path = providerBinary(provider);
      return path ? { path } : null;
    });
  const ttlMs = options.ttlMs ?? SIGN_IN_TTL_MS;
  const attempts = new Map<string, Attempt>();

  const keyOf = (t: AccountTarget) =>
    `${t.userId}:${t.provider}:${t.profileId ?? (t.provider === 'claude' ? (t.projectId ?? '') : '')}`;

  /** The CLI to run, or null when not installed. A profile's directory comes from the stored profile. */
  function cliFor(target: AccountTarget): ResultAsync<AccountCli | null, DomainError> {
    const installed = command(target.provider);
    if (!target.profileId) {
      return ResultAsync.fromPromise(resolveClaudeProfileRouteOptions(target), () =>
        internal('Could not read the profile'),
      ).map(({ claudeConfigDir }) => {
        const env = claudeProfileEnv(claudeConfigDir);
        return installed && env ? { ...installed, env } : installed;
      });
    }
    if (target.provider !== 'claude') return errAsync(badRequest('Only Claude has profiles'));
    return ResultAsync.fromPromise(
      getServices().agentProfiles.resolveProfile(target.profileId, target.userId),
      () => internal('Could not read the profile'),
    ).andThen((resolved) => {
      const env = claudeProfileEnv(resolved.env.CLAUDE_CONFIG_DIR);
      // Never fall back to the default account for a profile that is not there.
      if (!resolved.profile || !env) return errAsync(notFound('Profile not found'));
      return okAsync(installed ? { ...installed, env } : null);
    });
  }

  async function read(target: AccountTarget, cli: AccountCli | null): Promise<ProviderAccount> {
    const { provider } = target;
    if (!cli) return { provider, state: 'not-installed' };
    const account = await adapters[provider].read(cli);
    const hasKey = target.hasStoredKey || hasEnvCredential(provider);
    if (hasKey && (account.state === 'signed-out' || account.state === 'unknown')) {
      return { provider, state: 'configured' };
    }
    return { provider, ...account };
  }

  /** Moves the attempt, and ends its process once it is over. False when refused. */
  function advance(
    target: AccountTarget,
    attempt: Attempt,
    event: SignInEvent,
    patch: Partial<SignInAttempt> = {},
  ): boolean {
    const state = nextSignInState(attempt.view.state, event);
    if (!state) return false;
    attempt.view = { ...attempt.view, ...patch, state };
    if (isSignInOver(state)) {
      clearTimeout(attempt.timer);
      attempt.process?.stop();
      // Neither the link nor the code is kept once they are of no use.
      delete attempt.view.url;
      delete attempt.view.userCode;
      log.info('Provider sign-in ended', {
        namespace: 'provider-account',
        provider: target.provider,
        outcome: state,
      });
    }
    return true;
  }

  function begin(target: AccountTarget, cli: AccountCli): SignInAttempt {
    const key = keyOf(target);
    const previous = attempts.get(key);
    if (previous) advance(target, previous, 'cancel');
    const attempt: Attempt = { view: { id: randomUUID(), state: 'starting', needsCode: false } };
    attempts.set(key, attempt);
    attempt.timer = setTimeout(
      () => advance(target, attempt, 'expire', { error: 'The sign-in expired.' }),
      ttlMs,
    );
    attempt.timer.unref?.();
    const started = adapters[target.provider].signIn(cli, {
      prompt: (prompt) => advance(target, attempt, 'prompted', prompt),
      done: (result) =>
        result.ok
          ? advance(target, attempt, 'succeeded')
          : advance(target, attempt, 'failed', { error: result.error }),
    });
    attempt.process = started;
    if (isSignInOver(attempt.view.state)) started.stop();
    return attempt.view;
  }

  function requireCli(target: AccountTarget): ResultAsync<AccountCli, DomainError> {
    return cliFor(target).andThen((cli) =>
      cli ? okAsync(cli) : errAsync(conflict('The provider is not installed on this runner')),
    );
  }

  return {
    status(target: AccountTarget): ResultAsync<ProviderAccount, DomainError> {
      return cliFor(target).andThen((cli) => ResultAsync.fromSafePromise(read(target, cli)));
    },

    signOut(target: AccountTarget): ResultAsync<ProviderAccount, DomainError> {
      return requireCli(target).andThen((cli) => {
        const attempt = attempts.get(keyOf(target));
        if (attempt) advance(target, attempt, 'cancel');
        return ResultAsync.fromSafePromise(adapters[target.provider].signOut(cli)).andThen((ok) => {
          log.info('Provider sign-out', {
            namespace: 'provider-account',
            provider: target.provider,
            outcome: ok ? 'succeeded' : 'failed',
          });
          return ok
            ? ResultAsync.fromSafePromise(read(target, cli))
            : errAsync(internal('The provider did not sign out'));
        });
      });
    },

    startSignIn(target: AccountTarget): ResultAsync<SignInAttempt, DomainError> {
      return requireCli(target).map((cli) => begin(target, cli));
    },

    /** The latest attempt, or null when there was none. */
    signIn(target: AccountTarget): SignInAttempt | null {
      return attempts.get(keyOf(target))?.view ?? null;
    },

    submitCode(target: AccountTarget, code: string): ResultAsync<SignInAttempt, DomainError> {
      const attempt = attempts.get(keyOf(target));
      const value = code.trim();
      if (!value || /\s/.test(value)) return errAsync(badRequest('Paste the code from the page'));
      if (!attempt?.process?.submitCode || !advance(target, attempt, 'code_submitted')) {
        return errAsync(conflict('No sign-in is waiting for a code'));
      }
      attempt.process.submitCode(value);
      return okAsync(attempt.view);
    },

    cancelSignIn(target: AccountTarget): void {
      const attempt = attempts.get(keyOf(target));
      if (attempt) advance(target, attempt, 'cancel');
    },
  };
}

export type ProviderAccountService = ReturnType<typeof createProviderAccountService>;
