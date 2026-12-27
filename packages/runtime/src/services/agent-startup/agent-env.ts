import type { AgentProvider } from '@funny/shared';

import { hostRunnerEnv } from '../../lib/host-runner-port.js';
import { getServices } from '../service-registry.js';

/** Environment variables to add to an agent subprocess. */
interface EnvVars {
  [name: string]: string;
}

/** The user's saved API keys for `provider`, as the variables its agent reads. */
export async function loadProviderKeyEnv(
  userId: string,
  provider: AgentProvider,
): Promise<EnvVars> {
  const { PROVIDER_KEY_REGISTRY } = await import('@funny/shared/models');
  const relevantKeys = PROVIDER_KEY_REGISTRY.filter(
    (k) => k.envVar && k.requiredByProviders?.includes(provider),
  );
  const env: EnvVars = {};
  for (const keyConfig of relevantKeys) {
    const keyValue = await getServices().profile.getProviderKey(userId, keyConfig.id);
    if (keyValue && keyConfig.envVar) {
      env[keyConfig.envVar] = keyValue;
    }
  }
  return env;
}

/**
 * Sandbox runners (thread-sandboxes) hold no model credential: Claude agents
 * call Anthropic through the server's LLM proxy with the sandbox's proxy token,
 * and the server adds the owner's real credential. Explicit per provider —
 * the token is scrubbed from every other child environment.
 */
export function llmProxyEnv(
  provider: AgentProvider,
  env: Record<string, string | undefined> = process.env,
): EnvVars {
  const token = env.FUNNY_LLM_PROXY_TOKEN;
  const server = env.TEAM_SERVER_URL;
  if (!token || !server || provider !== 'claude') return {};
  return {
    ANTHROPIC_BASE_URL: `${server.replace(/\/+$/, '')}/api/llm-proxy/anthropic`,
    ANTHROPIC_AUTH_TOKEN: token,
  };
}

async function loadGitIdentityEnv(userId: string): Promise<EnvVars> {
  const gitIdentity = await getServices().profile.getGitIdentity(userId);
  if (!gitIdentity) return {};
  return {
    GIT_AUTHOR_NAME: gitIdentity.name,
    GIT_AUTHOR_EMAIL: gitIdentity.email,
    GIT_COMMITTER_NAME: gitIdentity.name,
    GIT_COMMITTER_EMAIL: gitIdentity.email,
  };
}

/** `$BROWSER` → open URLs in the thread's browser session (see open-url-bridge). */
async function loadBrowserOpenEnv(userId: string, threadId: string): Promise<EnvVars> {
  const { browserOpenEnv } = await import('../browser-automation/open-url-bridge.js');
  return browserOpenEnv(userId, threadId);
}

/**
 * Resolve per-user API keys, git identity, the assets dir and the runner's own
 * port for agent subprocesses. Returns undefined without a user, so the
 * orchestrator keeps the inherited environment.
 */
export async function buildAgentEnv(input: {
  threadId: string;
  userId?: string;
  provider: AgentProvider;
  assetsDir?: string;
}): Promise<EnvVars | undefined> {
  const { threadId, userId, provider, assetsDir } = input;
  if (!userId) return undefined;

  const env: EnvVars = {
    ...(await loadProviderKeyEnv(userId, provider)),
    ...llmProxyEnv(provider),
    ...(await loadGitIdentityEnv(userId)),
    ...(await loadBrowserOpenEnv(userId, threadId)),
    ...hostRunnerEnv(),
  };
  // Created and checked by `usableAssetsDir`.
  if (assetsDir) env.FUNNY_ASSETS_DIR = assetsDir;
  return env;
}
