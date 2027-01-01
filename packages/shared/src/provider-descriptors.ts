/**
 * The registry of the agent providers funny ships: one descriptor per provider,
 * data only, read by the client, the server and the runner. The lists of
 * providers, their types, labels, defaults and limits derive from it, so none is
 * written by hand elsewhere (`fitness:provider-lists`).
 *
 * Adding a provider: its entry here (over its manifest in `provider-manifests.ts`
 * when it speaks ACP) and its process class in `core/agents/process-factory.ts`,
 * which does not compile until it is there.
 *
 * What goes in a descriptor: a fact, or a yes/no that code common to every
 * provider asks. A procedure of one provider stays in its class, and the
 * allow-lists that guard a security rule (`READ_ONLY_PROVIDERS`,
 * `TOOL_LIST_PROVIDERS`…) stay beside their rule.
 */

import type { ProviderManifest } from './provider-manifest.js';
import { ACP_MANIFESTS } from './provider-manifests.js';
import type { AttachmentLimits } from './provider-types.js';

const KB = 1024;
const MB = 1024 * 1024;

/** How the provider's CLI is found, installed and signed in to on a runner. */
export interface ProviderSetup {
  /** The npm package that installs the CLI, or null when npm has none. */
  package: string | null;
  binary: string;
  /** Env vars, in priority order, that name another executable. */
  binEnvVars: readonly string[];
  /** The sign-in command shown to the user and run in their terminal. */
  login: string;
  /** Arguments that exit 0 when signed in and 1 when not; absent when the CLI has none. */
  authStatusArgs?: readonly string[];
  /** Env vars that hold a credential the CLI uses without a sign-in. */
  credentialEnvVars: readonly string[];
}

interface ProviderCapabilities {
  /**
   * The agent resumes a session without streaming its history again. Without it a
   * resume goes through context recovery (`shouldForceColdPathRecovery`).
   */
  resumesWithoutReplay: boolean;
  /** The provider takes an effort (reasoning) level. */
  effort: boolean;
}

export interface ProviderDescriptor {
  label: string;
  /** `dynamic`: the runner asks the provider for its models, so any id is accepted. */
  catalog: 'static' | 'dynamic';
  defaultModel: string;
  attachmentLimits: AttachmentLimits;
  setup: ProviderSetup;
  capabilities: ProviderCapabilities;
}

/** A descriptor over an ACP manifest, which already holds what starting the CLI needs. */
function acpProvider(
  manifest: ProviderManifest,
  own: {
    setup: Omit<ProviderSetup, 'binary' | 'binEnvVars'>;
    capabilities: ProviderCapabilities;
  },
): ProviderDescriptor {
  return {
    label: manifest.label,
    catalog: manifest.models.kind,
    defaultModel: manifest.models.defaultModel,
    attachmentLimits: manifest.attachmentLimits,
    setup: {
      ...own.setup,
      binary: manifest.spawn.command,
      binEnvVars: manifest.spawn.binEnvVars,
    },
    capabilities: own.capabilities,
  };
}

/** Every provider a thread can run on, in the order the pickers show them. */
export const PROVIDER_DESCRIPTORS = {
  claude: {
    label: 'Claude',
    catalog: 'static',
    defaultModel: 'opus-5.6',
    // Anthropic accepts about 32 MB per request.
    attachmentLimits: { inlineMaxBytes: 100 * KB, uploadMaxBytes: 25 * MB, hardMaxBytes: 30 * MB },
    setup: {
      package: '@anthropic-ai/claude-code',
      binary: 'claude',
      // Found by its own resolver (`core/agents/claude-executable.ts`), never by this list.
      binEnvVars: ['CLAUDE_BINARY_PATH'],
      login: 'claude auth login',
      authStatusArgs: ['auth', 'status'],
      credentialEnvVars: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN'],
    },
    capabilities: { resumesWithoutReplay: true, effort: true },
  },
  codex: {
    label: 'Codex',
    catalog: 'static',
    defaultModel: 'gpt-5.6-sol',
    // OpenAI accepts about 25 MB per request.
    attachmentLimits: { inlineMaxBytes: 100 * KB, uploadMaxBytes: 20 * MB, hardMaxBytes: 25 * MB },
    setup: {
      package: '@openai/codex',
      binary: 'codex',
      binEnvVars: ['CODEX_BINARY_PATH', 'CODEX_BIN'],
      login: 'codex login --device-auth',
      authStatusArgs: ['login', 'status'],
      credentialEnvVars: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
    },
    capabilities: { resumesWithoutReplay: true, effort: true },
  },
  pi: {
    label: 'Pi',
    catalog: 'dynamic',
    defaultModel: 'default',
    // Pi routes to several upstream providers: the smallest common ceiling.
    attachmentLimits: { inlineMaxBytes: 100 * KB, uploadMaxBytes: 10 * MB, hardMaxBytes: 15 * MB },
    setup: {
      package: '@earendil-works/pi-coding-agent',
      binary: 'pi',
      binEnvVars: [],
      login: 'pi',
      credentialEnvVars: [],
    },
    capabilities: { resumesWithoutReplay: true, effort: true },
  },
  cursor: acpProvider(ACP_MANIFESTS.cursor, {
    setup: {
      package: null,
      login: 'cursor-agent login',
      credentialEnvVars: ['CURSOR_API_KEY'],
    },
    capabilities: { resumesWithoutReplay: false, effort: false },
  }),
  opencode: acpProvider(ACP_MANIFESTS.opencode, {
    setup: { package: 'opencode-ai', login: 'opencode auth login', credentialEnvVars: [] },
    capabilities: { resumesWithoutReplay: false, effort: false },
  }),
  antigravity: acpProvider(ACP_MANIFESTS.antigravity, {
    // Google ships agy as a native binary with no npm package: install it by hand
    // on the runner. `agy acp --login` signs in with Google and exits.
    setup: { package: null, login: 'agy acp --login', credentialEnvVars: [] },
    capabilities: { resumesWithoutReplay: true, effort: false },
  }),
  grok: acpProvider(ACP_MANIFESTS.grok, {
    // `--device-auth` prints a code to enter in any browser: the runner may have none.
    setup: {
      package: '@xai-official/grok',
      login: 'grok login --device-auth',
      credentialEnvVars: ['XAI_API_KEY'],
    },
    capabilities: { resumesWithoutReplay: true, effort: true },
  }),
} as const satisfies Record<keyof typeof ACP_MANIFESTS, ProviderDescriptor> &
  Record<string, ProviderDescriptor>;

/** A provider a thread can run on, known at compile time. */
export type ProviderId = keyof typeof PROVIDER_DESCRIPTORS;

/** Every provider id, in picker order. */
// SAFETY: PROVIDER_DESCRIPTORS is a const literal with at least one entry, so
// Object.keys returns exactly its ProviderId keys, never an empty list.
export const PROVIDER_IDS = Object.keys(PROVIDER_DESCRIPTORS) as [ProviderId, ...ProviderId[]];

const DESCRIPTOR_BY_ID = new Map<string, ProviderDescriptor>(Object.entries(PROVIDER_DESCRIPTORS));

/**
 * The descriptor of a provider, or undefined for one funny does not ship (an
 * external provider loaded by a runner, `llm-api`, a retired id). A caller takes
 * the careful answer then: a capability nobody declared is absent.
 */
export function getProviderDescriptor(provider: string): ProviderDescriptor | undefined {
  return DESCRIPTOR_BY_ID.get(provider);
}

/** A value per provider id; an id funny does not ship has none. */
export interface ByProvider<V> {
  [providerId: string]: V;
}

/** One value per provider id, read from its descriptor. */
export function byProvider<V>(read: (descriptor: ProviderDescriptor) => V): ByProvider<V> {
  return Object.fromEntries([...DESCRIPTOR_BY_ID].map(([id, d]) => [id, read(d)]));
}

/** Whether a provider's models are discovered at runtime, so any id is accepted. */
export function hasDynamicCatalog(provider: string): boolean {
  return getProviderDescriptor(provider)?.catalog === 'dynamic';
}

/** The providers a runner is asked for their models. */
export const DYNAMIC_MODEL_PROVIDER_IDS: readonly ProviderId[] =
  PROVIDER_IDS.filter(hasDynamicCatalog);
