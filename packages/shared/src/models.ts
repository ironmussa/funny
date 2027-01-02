/**
 * Centralized model registry for all agent providers.
 *
 * Single source of truth: `MODEL_REGISTRY` drives model IDs, labels,
 * context windows, i18n keys, and the TypeScript unions below. Zod
 * schemas (runtime) and the client's provider catalog derive from
 * this file too — do not duplicate model lists elsewhere.
 */

import { claudeCodeVersionMeets } from './claude-code-version.js';
import type { AgentProvider, FollowUpMode, PermissionMode, ThreadMode } from './primitives.js';
// Everything a provider declares about itself (label, default model, limits, catalog
// kind) comes from its descriptor. This file adds the Claude and Codex catalogs.
import {
  byProvider,
  hasDynamicCatalog,
  PROVIDER_DESCRIPTORS,
  PROVIDER_IDS,
  type ByProvider,
  type ProviderId,
} from './provider-descriptors.js';
import {
  antigravityModels,
  cursorModels,
  grokModels,
  opencodeModels,
  piModels,
} from './provider-manifests.js';
import type { AttachmentLimits, ModelDefinition, ProviderKeyConfig } from './provider-types.js';

export type { AttachmentLimits, ModelDefinition, ProviderKeyConfig } from './provider-types.js';

// ── Application defaults ────────────────────────────────────────
// Change these values to update defaults across the entire codebase.

export const DEFAULT_PROVIDER: AgentProvider = 'claude';
export const DEFAULT_THREAD_MODE: ThreadMode = 'local';
export const DEFAULT_FOLLOW_UP_MODE: FollowUpMode = 'queue';
export const DEFAULT_PERMISSION_MODE: PermissionMode = 'autoEdit';

/** How much each mode holds an agent back, the loosest first. */
const PERMISSION_MODE_STRICTNESS: Readonly<Record<PermissionMode, number>> = {
  autoEdit: 0,
  auto: 1,
  confirmEdit: 2,
  plan: 3,
  ask: 4,
};

const isPermissionMode = (mode: string): mode is PermissionMode =>
  Object.hasOwn(PERMISSION_MODE_STRICTNESS, mode);

/**
 * The mode a thread an agent starts gets: the one it would have, or its
 * parent's when that one is stricter. An agent whose calls a person approves
 * must not get them run by a child that asks nobody.
 */
export function spawnedPermissionMode(
  own: string | null | undefined,
  parent: string | null | undefined,
): PermissionMode {
  const mode = own && isPermissionMode(own) ? own : DEFAULT_PERMISSION_MODE;
  if (!parent || !isPermissionMode(parent)) return mode;
  return PERMISSION_MODE_STRICTNESS[parent] > PERMISSION_MODE_STRICTNESS[mode] ? parent : mode;
}

/**
 * Whether a follow-up waits for the running turn whatever the project's
 * follow-up mode: cutting a Claude turn that thinks for long can leave a
 * partial `thinking` block that breaks the session's resume. The runner decides
 * the delivery with it, and the composer says what will happen.
 */
export function followUpNeverCutsTurn(provider: string, effort: string | undefined): boolean {
  return provider === 'claude' && (effort === 'xhigh' || effort === 'max');
}

// ── Model registry (single source of truth) ────────────────────

/**
 * Attachment size limits used by the prompt input. Numbers reflect the
 * upstream API ceilings (request payload limit, inline-data cap) and a
 * tiered strategy:
 *
 *   - `inlineMaxBytes`   → embed file contents directly in the prompt
 *                          (single turn cost in tokens; cheap UX-wise).
 *   - `uploadMaxBytes`   → write to runner disk so the agent reads on
 *                          demand with the Read tool (lazy, paginated).
 *                          Above `inlineMaxBytes`, below `hardMaxBytes`.
 *   - `hardMaxBytes`     → reject; file does not fit in a single request
 *                          payload to the provider.
 *
 * Per-provider defaults reflect the smallest provider in the family. A
 * specific model can tighten or relax via `ModelDefinition.attachmentLimits`.
 */
// `minClaudeCode`: the Claude Code version whose changelog entry adds the model
// ("Added Claude Opus 5.5 (`claude-opus-5-5`)" under 2.1.280). A model whose
// entry the changelog does not have declares none.
const claudeModels = {
  haiku: {
    id: 'claude-haiku-4-5-20251001',
    label: 'Haiku 4.5',
    contextWindow: 200_000,
    i18nKey: 'haiku',
  },
  'haiku-5.5': {
    id: 'claude-haiku-5-5',
    label: 'Haiku 5.5',
    contextWindow: 1_000_000,
    i18nKey: 'haiku55',
    minClaudeCode: '2.1.293',
  },
  sonnet: {
    id: 'claude-sonnet-4-5-20250929',
    label: 'Sonnet 4.5',
    contextWindow: 200_000,
    i18nKey: 'sonnet',
  },
  'sonnet-4.6': {
    id: 'claude-sonnet-4-6[1m]',
    label: 'Sonnet 4.6',
    contextWindow: 1_000_000,
    i18nKey: 'sonnet46',
  },
  'sonnet-5.6': {
    id: 'claude-sonnet-5-6',
    label: 'Sonnet 5.6',
    contextWindow: 1_000_000,
    i18nKey: 'sonnet56',
    minClaudeCode: '2.1.354',
  },
  opus: {
    id: 'claude-opus-4-6[1m]',
    label: 'Opus 4.6',
    contextWindow: 1_000_000,
    i18nKey: 'opus',
  },
  'opus-4.7': {
    id: 'claude-opus-4-7[1m]',
    label: 'Opus 4.7',
    contextWindow: 1_000_000,
    i18nKey: 'opus47',
  },
  'opus-4.8': {
    id: 'claude-opus-4-8[1m]',
    label: 'Opus 4.8',
    contextWindow: 1_000_000,
    i18nKey: 'opus48',
  },
  'opus-5': {
    id: 'claude-opus-5',
    label: 'Opus 5',
    contextWindow: 1_000_000,
    i18nKey: 'opus5',
    minClaudeCode: '2.1.219',
  },
  'opus-5.5': {
    id: 'claude-opus-5-5',
    label: 'Opus 5.5',
    contextWindow: 1_000_000,
    i18nKey: 'opus55',
    minClaudeCode: '2.1.280',
  },
  'opus-5.6': {
    id: 'claude-opus-5-6',
    label: 'Opus 5.6',
    contextWindow: 1_000_000,
    i18nKey: 'opus56',
    minClaudeCode: '2.1.354',
  },
  'mythos-5.2': {
    id: 'claude-mythos-5-2',
    label: 'Mythos 5.2',
    contextWindow: 1_000_000,
    i18nKey: 'mythos52',
  },
  'fable-5.2': {
    id: 'claude-fable-5-2',
    label: 'Fable 5.2',
    contextWindow: 1_000_000,
    i18nKey: 'fable52',
    minClaudeCode: '2.1.321',
  },
  'fable-5.1': {
    id: 'claude-fable-5-1',
    label: 'Fable 5.1',
    contextWindow: 1_000_000,
    i18nKey: 'fable51',
    minClaudeCode: '2.1.257',
  },
  'fable-5': {
    id: 'claude-fable-5[1m]',
    label: 'Fable 5',
    contextWindow: 1_000_000,
    i18nKey: 'fable5',
    minClaudeCode: '2.1.170',
  },
} as const satisfies Record<string, ModelDefinition>;

// Codex owns its catalog independently of ACP. Context windows are the default ones of
// `codex debug models --bundled`; a running thread shows the one Codex reports.
export const codexModels = {
  'gpt-6.3-astra': {
    id: 'gpt-6.3-astra',
    label: 'GPT-6.3 Astra',
    contextWindow: 272_000,
    i18nKey: 'gpt63astra',
  },
  'gpt-6.2-sol': {
    id: 'gpt-6.2-sol',
    label: 'GPT-6.2 Sol',
    contextWindow: 500_000,
    i18nKey: 'gpt62sol',
  },
  'gpt-6.2-astra': {
    id: 'gpt-6.2-astra',
    label: 'GPT-6.2 Astra',
    contextWindow: 272_000,
    i18nKey: 'gpt62astra',
  },
  'gpt-6.1-sol': {
    id: 'gpt-6.1-sol',
    label: 'GPT-6.1 Sol',
    contextWindow: 500_000,
    i18nKey: 'gpt61sol',
  },
  'gpt-6.1-terra': {
    id: 'gpt-6.1-terra',
    label: 'GPT-6.1 Terra',
    contextWindow: 500_000,
    i18nKey: 'gpt61terra',
  },
  'gpt-6-astra': {
    id: 'gpt-6-astra',
    label: 'GPT-6 Astra',
    contextWindow: 272_000,
    i18nKey: 'gpt6astra',
  },
  'gpt-6-sol': {
    id: 'gpt-6-sol',
    label: 'GPT-6 Sol',
    contextWindow: 272_000,
    i18nKey: 'gpt6sol',
  },
  'gpt-6-luna': {
    id: 'gpt-6-luna',
    label: 'GPT-6 Luna',
    contextWindow: 272_000,
    i18nKey: 'gpt6luna',
  },
  'gpt-5.6-sol': {
    id: 'gpt-5.6-sol',
    label: 'GPT-5.6 Sol',
    contextWindow: 272_000,
    i18nKey: 'gpt56sol',
  },
  'gpt-5.6-terra': {
    id: 'gpt-5.6-terra',
    label: 'GPT-5.6 Terra',
    contextWindow: 272_000,
    i18nKey: 'gpt56terra',
  },
  'gpt-5.6-luna': {
    id: 'gpt-5.6-luna',
    label: 'GPT-5.6 Luna',
    contextWindow: 272_000,
    i18nKey: 'gpt56luna',
  },
  'gpt-5.5': { id: 'gpt-5.5', label: 'GPT-5.5', contextWindow: 272_000, i18nKey: 'gpt55' },
  'gpt-5.4': { id: 'gpt-5.4', label: 'GPT-5.4', contextWindow: 272_000, i18nKey: 'gpt54' },
  'gpt-5.4-mini': {
    id: 'gpt-5.4-mini',
    label: 'GPT-5.4 Mini',
    contextWindow: 272_000,
    i18nKey: 'gpt54mini',
  },
  'gpt-5.2': { id: 'gpt-5.2', label: 'GPT-5.2', contextWindow: 272_000, i18nKey: 'gpt52' },
} as const satisfies Record<string, ModelDefinition>;

export const MODEL_REGISTRY = {
  claude: claudeModels,
  codex: codexModels,
  pi: piModels,
  cursor: cursorModels,
  opencode: opencodeModels,
  antigravity: antigravityModels,
  grok: grokModels,
} as const satisfies Record<ProviderId, Record<string, ModelDefinition>>;

/**
 * The automatic model (openspec `auto-model-routing`): the server chooses a
 * real one, of any provider, at the start of each turn, and the thread's
 * `provider` is the one its last turn ran on. It is not in the registry, so no
 * list offers it, automations and factory steps refuse it, and `resolveModelId`
 * throws before it could reach a provider. Not `auto`: a provider's own catalog
 * can have a model with that name.
 */
export const AUTO_MODEL = 'funny-auto';

/** Whether `model` is the automatic one. */
export function isAutoModel(model: string | null | undefined): boolean {
  return model === AUTO_MODEL;
}

// ── Derived model type unions ─────────────────────────────────

export type ClaudeModel = keyof typeof claudeModels;
export type CodexModel = keyof typeof codexModels;
export type AgentModel = { [P in ProviderId]: ModelsOf<P> }[ProviderId] | typeof AUTO_MODEL;

// Helper: narrow a provider string to keys of its sub-registry.
type ModelsOf<P extends keyof typeof MODEL_REGISTRY> = keyof (typeof MODEL_REGISTRY)[P];

export const DEFAULT_MODEL: AgentModel = PROVIDER_DESCRIPTORS.claude.defaultModel;

// ── Per-provider defaults ─────────────────────────────────────

// SAFETY: each descriptor's defaultModel is a key of its provider's table in
// MODEL_REGISTRY (a static entry, or the dynamic catalog's `default`); a test checks it.
const PROVIDER_DEFAULT_MODEL = byProvider((d) => d.defaultModel as AgentModel);

// ── Per-provider attachment limits ────────────────────────────
// Each provider's ceilings are in its descriptor. We keep `inlineMaxBytes` low (100 KB)
// across the board so the prompt stays cheap per turn — larger files should go through
// the upload path so the agent reads them on demand with the Read tool.

const KB = 1024;
const MB = 1024 * 1024;

// The smallest common ceiling of the backends these two can reach.
const UNLISTED_ATTACHMENT_LIMITS: AttachmentLimits = {
  inlineMaxBytes: 100 * KB,
  uploadMaxBytes: 10 * MB,
  hardMaxBytes: 15 * MB,
};

const PROVIDER_ATTACHMENT_LIMITS: ByProvider<AttachmentLimits> = {
  'llm-api': UNLISTED_ATTACHMENT_LIMITS,
  external: UNLISTED_ATTACHMENT_LIMITS,
  ...byProvider((d) => d.attachmentLimits),
};

// ── Retired providers ────────────────────────────────────────

/**
 * Providers funny had and no longer runs, by id. Their threads stay readable
 * under their name, and starting one is refused (`retiredProviderProblem`),
 * never handed to another provider.
 */
const RETIRED_PROVIDERS = { deepagent: 'Deep Agent', gemini: 'Gemini' } as const;

/** Whether `provider` is one funny used to have. */
export function isRetiredProvider(provider: string): provider is keyof typeof RETIRED_PROVIDERS {
  return Object.hasOwn(RETIRED_PROVIDERS, provider);
}

// ── Provider labels ──────────────────────────────────────────

export interface ModelInfo {
  value: AgentModel;
  label: string;
}

export const PROVIDER_LABELS: ByProvider<string> = {
  ...RETIRED_PROVIDERS,
  ...byProvider((d) => d.label),
};

/**
 * Every provider id funny knows at compile time: the providers of the registry,
 * plus `llm-api` and `external`. Validation and discovery accept this set; another
 * id falls through the runtime provider registry.
 */
export const KNOWN_PROVIDER_IDS: string[] = [...PROVIDER_IDS, 'llm-api', 'external'];

// ── Permission mode mapping (Claude SDK specific) ─────────────
// See PermissionMode in shared/primitives.ts for the canonical mapping table
// and the naming-trap note (funny.autoEdit ≠ claude.acceptEdits).
// `autoEdit` deliberately maps to `bypassPermissions`, not `acceptEdits`.

const CLAUDE_PERMISSION_MAP: Record<PermissionMode, string> = {
  plan: 'plan',
  auto: 'auto',
  autoEdit: 'bypassPermissions',
  confirmEdit: 'default',
  ask: 'default',
};

// ── Ask-mode tools (read-only) ───────────────────────────────

const CLAUDE_ASK_TOOLS = ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch'];

// ── Default tools per provider ────────────────────────────────

const CLAUDE_DEFAULT_TOOLS = [
  'Read',
  'Edit',
  'Write',
  'Bash',
  'Glob',
  'Grep',
  'WebSearch',
  'WebFetch',
  'Task',
  'TodoWrite',
  'NotebookEdit',
];

// LLM API manages its own tools via ToolRunner — no default tool list needed
const LLM_API_DEFAULT_TOOLS = ['bash', 'read', 'edit', 'glob', 'grep'];

// ── Provider Key Registry ────────────────────────────────────
// Central registry of per-user API keys. Adding a new provider here
// automatically enables it in Settings UI and agent-runner env injection.

export const PROVIDER_KEY_REGISTRY: ProviderKeyConfig[] = [
  {
    id: 'github',
    label: 'GitHub Personal Access Token',
    helpUrl: 'https://github.com/settings/tokens',
    description: 'Used for push, PR, and private repo operations.',
    envVar: 'GH_TOKEN',
  },
  {
    id: 'openai',
    label: 'OpenAI API Key',
    helpUrl: 'https://platform.openai.com/api-keys',
    description: 'Required for Codex models.',
    envVar: 'OPENAI_API_KEY',
    requiredByProviders: ['codex'],
  },
  {
    id: 'xai',
    label: 'xAI API Key',
    helpUrl: 'https://console.x.ai/',
    description:
      'Used by Grok when the runner has no Grok login. Alternatively run `grok login --device-auth` once on the runner.',
    envVar: 'XAI_API_KEY',
    requiredByProviders: ['grok'],
  },
  {
    id: 'cursor',
    label: 'Cursor API Key',
    helpUrl: 'https://cursor.com/dashboard',
    description:
      'Used by the Cursor CLI ACP adapter. Alternatively run `cursor-agent login` once on the runner.',
    envVar: 'CURSOR_API_KEY',
    requiredByProviders: ['cursor'],
  },
  {
    // thread-sandboxes: stays on the server. Sandbox agents reach Anthropic through
    // the server's LLM proxy, which adds it per request — never sent to a runner.
    id: 'claude-subscription',
    label: 'Claude subscription token (sandboxes)',
    serverOnly: true,
    helpUrl: 'https://code.claude.com/docs/en/authentication',
    description:
      'Run `claude setup-token` and paste the token. Agents in sandboxes use your subscription through the server; the token never reaches the sandbox.',
  },
  {
    id: 'assemblyai',
    label: 'AssemblyAI API Key',
    helpUrl: 'https://www.assemblyai.com/dashboard/signup',
    description: 'Enables voice dictation in the prompt input.',
  },
];

// ── Internal lookup helpers ──────────────────────────────────

function isRegistryProvider(provider: AgentProvider): provider is keyof typeof MODEL_REGISTRY {
  return provider in MODEL_REGISTRY;
}

function getModelDefinition(
  provider: AgentProvider,
  model: AgentModel,
): ModelDefinition | undefined {
  if (!isRegistryProvider(provider)) return undefined;
  const bucket: Record<string, ModelDefinition> = MODEL_REGISTRY[provider];
  return bucket[model];
}

// ── Public API ────────────────────────────────────────────────

/** Resolve a friendly model name to the full model ID for the given provider. */
export function resolveModelId(provider: AgentProvider, model: AgentModel): string {
  if (provider === 'llm-api') {
    // LLM API uses full model IDs directly — pass through
    return model;
  }
  if (!isRegistryProvider(provider)) {
    throw new Error(`Unknown provider: ${provider}`);
  }
  const def = getModelDefinition(provider, model);
  if (!def) {
    // A dynamic catalog is discovered at runtime: the selected value may already be the
    // id the provider expects, so it passes through.
    if (hasDynamicCatalog(provider)) return model;
    const providerLabel = PROVIDER_LABELS[provider] ?? provider;
    throw new Error(`Unknown ${providerLabel} model: ${model}`);
  }
  return def.id;
}

/** Get the default model for a provider. */
/**
 * The oldest Claude Code version that runs a Claude model, by its key
 * (`opus-5.5`) or its full id (`claude-opus-5-5`); undefined when it declares none.
 */
export function claudeModelMinClaudeCode(
  model: string,
  models: Record<string, ModelDefinition> = claudeModels,
): string | undefined {
  const definition = models[model] ?? Object.values(models).find((m) => m.id === model);
  return definition?.minClaudeCode;
}

/** The Claude models a Claude Code of `version` cannot run, with the version each needs. */
export function claudeModelsAbove(
  version: string | null,
  models: Record<string, ModelDefinition> = claudeModels,
): { model: string; needs: string }[] {
  if (version === null) return [];
  const out: { model: string; needs: string }[] = [];
  for (const [key, definition] of Object.entries(models)) {
    const needs = definition.minClaudeCode;
    if (needs && !claudeCodeVersionMeets(version, needs)) out.push({ model: key, needs });
  }
  return out;
}

export function getDefaultModel(provider: AgentProvider): AgentModel {
  if (provider === 'llm-api') return DEFAULT_MODEL;
  if (isRegistryProvider(provider)) return PROVIDER_DEFAULT_MODEL[provider];
  throw new Error(`Unknown provider: ${provider}`);
}

/** Get all available models for a provider. */
export function getProviderModels(provider: AgentProvider): AgentModel[] {
  if (provider === 'llm-api') return [];
  if (isRegistryProvider(provider)) {
    // SAFETY: the keys of a MODEL_REGISTRY bucket are exactly that provider's model
    // names, each a member of the AgentModel union.
    return Object.keys(MODEL_REGISTRY[provider]) as AgentModel[];
  }
  throw new Error(`Unknown provider: ${provider}`);
}

/** Get all available models for a provider with display labels. */
export function getProviderModelsWithLabels(provider: AgentProvider): ModelInfo[] {
  if (!isRegistryProvider(provider)) return [];
  const bucket: Record<string, ModelDefinition> = MODEL_REGISTRY[provider];
  return Object.entries(bucket).map(([value, def]) => ({
    // SAFETY: `value` is a key of a MODEL_REGISTRY bucket, so a member of AgentModel.
    value: value as AgentModel,
    label: def.label,
  }));
}

/** Get the context window for a model (falls back to provider sentinel, then 200k). */
export function getModelContextWindow(provider: AgentProvider, model: AgentModel): number {
  // A provider outside the registry has no default model to take it from.
  if (isAutoModel(model) && isRegistryProvider(provider)) {
    return getModelContextWindow(provider, getDefaultModel(provider));
  }
  return (
    getModelDefinition(provider, model)?.contextWindow ??
    getModelDefinition(provider, 'default')?.contextWindow ??
    200_000
  );
}

/**
 * Get the attachment size limits (inline / upload / hard cap) for a given
 * provider+model pair. Falls back to the provider default.
 */
export function getAttachmentLimits(provider: AgentProvider): AttachmentLimits {
  return PROVIDER_ATTACHMENT_LIMITS[provider] ?? PROVIDER_ATTACHMENT_LIMITS.claude;
}

/** Get the i18n key for a model, or undefined if unknown. */
export function getModelI18nKey(provider: AgentProvider, model: AgentModel): string | undefined {
  return getModelDefinition(provider, model)?.i18nKey;
}

/**
 * Resolve permission mode to the provider-specific SDK value.
 * Returns undefined for providers that don't support permission modes.
 */
export function resolvePermissionMode(
  provider: AgentProvider,
  mode: PermissionMode,
): string | undefined {
  if (provider === 'claude') return CLAUDE_PERMISSION_MAP[mode];
  // Codex and opencode map permission/session modes inside their own
  // ACP adapters (e.g. opencode's `session/set_mode`: plan → plan, else build),
  // so the shared resolver returns undefined for them.
  return undefined;
}

/**
 * Resolve permission mode for a session resume.
 * Claude's 'plan' mode must be downgraded to 'acceptEdits' on resume because
 * the plan was already approved in the original session. Other providers
 * don't have permission modes so this is a no-op.
 */
export function resolveResumePermissionMode(
  provider: AgentProvider,
  resolvedMode: string | undefined,
): string | undefined {
  if (provider === 'claude' && resolvedMode === 'plan') return 'acceptEdits';
  return resolvedMode;
}

/** Get default allowed tools for a provider. */
export function getDefaultAllowedTools(provider: AgentProvider): string[] {
  if (provider === 'claude') return [...CLAUDE_DEFAULT_TOOLS];
  if (provider === 'llm-api') return [...LLM_API_DEFAULT_TOOLS];
  return [];
}

/** Get read-only tools for ask mode (Claude only). */
export function getAskModeTools(): string[] {
  return [...CLAUDE_ASK_TOOLS];
}

/** Why an agent of `provider` cannot start because funny no longer has it, or null. */
export function retiredProviderProblem(provider: string): string | null {
  if (!isRetiredProvider(provider)) return null;
  return `${RETIRED_PROVIDERS[provider]} is no longer part of funny. The conversation stays here to read; to go on, choose another model or start a new thread.`;
}

/**
 * Why `model` cannot run on `provider`, or null when it can (or when there is
 * nothing to check). Providers with a dynamic catalog accept any non-empty id,
 * discovered at runtime; a provider outside the registry is not checked here.
 * The automatic model is refused on every provider, and without one. The runtime's thread
 * schemas and the issue factory's flow validation share this rule.
 */
export function providerModelProblem(
  provider: string | undefined,
  model: string | undefined,
): string | null {
  if (isAutoModel(model)) return 'The automatic model is only for threads';
  if (!provider || !model) return null;
  if (hasDynamicCatalog(provider)) return null;
  if (!Object.hasOwn(MODEL_REGISTRY, provider)) return null;
  // SAFETY: the check above proved `provider` names a MODEL_REGISTRY entry.
  const bucket: object = MODEL_REGISTRY[provider as keyof typeof MODEL_REGISTRY];
  return Object.hasOwn(bucket, model)
    ? null
    : `Invalid model "${model}" for provider "${provider}"`;
}

/** Check if a model belongs to the given provider. */
export function isModelForProvider(provider: AgentProvider, model: AgentModel): boolean {
  if (!isRegistryProvider(provider)) return false;
  return model in MODEL_REGISTRY[provider];
}

// Suppress unused-type warning on ModelsOf for consumers that only want the value map.
export type _ModelsOf<P extends keyof typeof MODEL_REGISTRY> = ModelsOf<P>;

/**
 * A read-only thread (`threads.read_only`: the issue factory's reviewer,
 * triage and sentinel). Its agent gets only these tools; its Bash runs in the
 * provider's OS sandbox, with no writes to the checkout, no network and no
 * credentials. Only the providers in `READ_ONLY_PROVIDERS` have such a
 * sandbox, so a read-only thread on another one does not start.
 */
export const READ_ONLY_AGENT_TOOLS: readonly string[] = [
  'Read',
  'Glob',
  'Grep',
  'Bash',
  'TodoWrite',
];
/**
 * The sub-agent tool of a read-only Claude thread (the reviewer's independent
 * review axes run in sub-agents). A sub-agent runs in the same process: its
 * tool calls go through the same read-only check and its Bash through the
 * same OS sandbox. Only the built-in `READ_ONLY_SUBAGENT_TYPES`, in the
 * foreground (`readOnlyDenial`). The SDK has named the tool `Task` and `Agent`.
 */
export const READ_ONLY_SUBAGENT_TOOLS: readonly string[] = ['Agent', 'Task'];
/** The sub-agents a read-only thread may start: built in, with no configuration a checkout or user brings. */
export const READ_ONLY_SUBAGENT_TYPES: readonly string[] = ['general-purpose', 'Explore'];
export const READ_ONLY_PROVIDERS: readonly AgentProvider[] = ['claude', 'codex'];

/**
 * Tools an automation run's agent may never use — automations are read-only
 * (they report findings; they don't change the repository or run commands).
 */
export const AUTOMATION_DISALLOWED_TOOLS: readonly string[] = [
  'Edit',
  'Write',
  'Bash',
  'NotebookEdit',
];

/** Providers whose agent can run in a sandbox: the ones its LLM proxy holds a credential for. */
export const SANDBOX_AGENT_PROVIDERS: readonly string[] = ['claude'];

/**
 * Providers an automation can run on: the ones that apply
 * `AUTOMATION_DISALLOWED_TOOLS`, and Codex, whose run is a read-only thread
 * (`automationRunsReadOnly`).
 */
export const AUTOMATION_PROVIDERS: readonly AgentProvider[] = ['claude', 'pi', 'codex'];

/**
 * True when an automation's thread must be read-only to hold its agent: Codex
 * ignores a list of denied tools, but has a read-only permission profile.
 */
export function automationRunsReadOnly(provider: string): boolean {
  return provider === 'codex';
}

/** What the plan card sends when the user accepts a plan as it is. */
export const PLAN_ACCEPTED_RESPONSE = 'Plan accepted';
