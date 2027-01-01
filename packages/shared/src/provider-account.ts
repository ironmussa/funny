/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: value-object
 * @domain layer: domain
 *
 * The Claude, Codex and Grok accounts a runner's CLIs use (openspec
 * `provider-account-login`), as the runner reports them to the client.
 */

export const ACCOUNT_PROVIDERS = ['claude', 'codex', 'grok'] as const;

export type AccountProvider = (typeof ACCOUNT_PROVIDERS)[number];

export function isAccountProvider(id: string): id is AccountProvider {
  return ACCOUNT_PROVIDERS.some((provider) => provider === id);
}

export const ACCOUNT_PROVIDER_LABELS: Record<AccountProvider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  grok: 'Grok',
};

/** `configured`: no session, but the runner has an API key or token. */
export type ProviderAccountState =
  | 'signed-in'
  | 'signed-out'
  | 'configured'
  | 'not-installed'
  | 'unknown';

export interface ProviderAccount {
  provider: AccountProvider;
  state: ProviderAccountState;
  /** Only what the CLI reports. */
  email?: string;
  plan?: string;
}

export type SignInState =
  | 'starting'
  | 'awaiting_user'
  | 'verifying'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'expired';

export interface SignInAttempt {
  id: string;
  state: SignInState;
  /** The provider's page to open. */
  url?: string;
  /** Codex and Grok: the code to enter on that page. */
  userCode?: string;
  /** Claude: the page gives back a code to submit here. */
  needsCode: boolean;
  error?: string;
}

export function isSignInOver(state: SignInState): boolean {
  return (
    state === 'succeeded' || state === 'failed' || state === 'cancelled' || state === 'expired'
  );
}

/** An id the advertised active built-ins list carries for a Claude or Codex turned off. */
export function disabledProviderMarker(provider: string): string {
  return `!${provider}`;
}
