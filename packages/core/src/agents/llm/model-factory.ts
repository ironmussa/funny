/**
 * Model Factory — resolves provider + model into connection details.
 *
 * Returns { baseURL, apiKey, modelId } for direct HTTP calls.
 * baseURL includes the API prefix (e.g. http://localhost:8317/v1) — callers
 * append the endpoint path (e.g. /chat/completions).
 */

// ── Provider Config ───────────────────────────────────────────

export interface LLMProviderConfig {
  anthropic?: {
    apiKey?: string;
    baseURL?: string;
  };
  openai?: {
    apiKey?: string;
    baseURL?: string;
  };
  ollama?: {
    baseURL?: string;
  };
}

// ── Resolved Model ───────────────────────────────────────────

export interface ResolvedModel {
  baseURL: string;
  apiKey?: string;
  modelId: string;
}

// ── Short name → full model ID maps ──────────────────────────

const ANTHROPIC_MODEL_ALIASES = new Map(
  Object.entries({
    opus: 'claude-opus-4-6',
    'opus-4.7': 'claude-opus-4-7',
    'opus-4.8': 'claude-opus-4-8',
    'opus-5': 'claude-opus-5',
    'opus-5.5': 'claude-opus-5-5',
    'opus-5.6': 'claude-opus-5-6',
    'fable-5': 'claude-fable-5',
    'fable-5.1': 'claude-fable-5-1',
    'fable-5.2': 'claude-fable-5-2',
    'mythos-5.2': 'claude-mythos-5-2',
    sonnet: 'claude-sonnet-4-5-20250929',
    'sonnet-5.6': 'claude-sonnet-5-6',
    haiku: 'claude-haiku-4-5-20251001',
    'haiku-5.5': 'claude-haiku-5-5',
  }),
);

const OPENAI_MODEL_ALIASES = new Map(
  Object.entries({
    'gpt-4': 'gpt-4-turbo',
    'gpt-4o': 'gpt-4o',
    o1: 'o1',
    // Claude short names — for OpenAI-compatible servers backed by Claude
    opus: 'claude-opus-4-6',
    'opus-4.7': 'claude-opus-4-7',
    'opus-4.8': 'claude-opus-4-8',
    'opus-5': 'claude-opus-5',
    'opus-5.5': 'claude-opus-5-5',
    'opus-5.6': 'claude-opus-5-6',
    'fable-5': 'claude-fable-5',
    'fable-5.1': 'claude-fable-5-1',
    'fable-5.2': 'claude-fable-5-2',
    'mythos-5.2': 'claude-mythos-5-2',
    sonnet: 'claude-sonnet-4-5-20250929',
    'sonnet-5.6': 'claude-sonnet-5-6',
    haiku: 'claude-haiku-4-5-20251001',
    'haiku-5.5': 'claude-haiku-5-5',
  }),
);

const MODEL_ALIASES_BY_PROVIDER = new Map([
  ['anthropic', ANTHROPIC_MODEL_ALIASES],
  ['openai', OPENAI_MODEL_ALIASES],
]);

function resolveModelId(provider: string, modelId: string): string {
  return MODEL_ALIASES_BY_PROVIDER.get(provider)?.get(modelId) || modelId;
}

// ── Factory ───────────────────────────────────────────────────

export class ModelFactory {
  private config: LLMProviderConfig;

  constructor(config: LLMProviderConfig = {}) {
    this.config = config;
  }

  /**
   * Resolve a provider + model ID into connection details.
   *
   * Returns { baseURL, apiKey, modelId } for direct HTTP calls.
   *
   * Examples:
   *   resolve('openai', 'sonnet')
   *   resolve('ollama', 'llama3:70b')
   *   resolve('openai', 'gpt-4-turbo')
   */
  resolve(
    provider: string,
    modelId: string,
    overrides?: { apiKey?: string; baseURL?: string },
  ): ResolvedModel {
    const resolvedId = resolveModelId(provider, modelId);

    switch (provider) {
      case 'anthropic': {
        const baseURL =
          overrides?.baseURL ?? this.config.anthropic?.baseURL ?? 'https://api.anthropic.com/v1';
        const apiKey =
          overrides?.apiKey ?? this.config.anthropic?.apiKey ?? process.env.ANTHROPIC_API_KEY;
        return { baseURL, apiKey, modelId: resolvedId };
      }

      case 'openai': {
        const baseURL =
          overrides?.baseURL ?? this.config.openai?.baseURL ?? 'https://api.openai.com/v1';
        const apiKey =
          overrides?.apiKey ?? this.config.openai?.apiKey ?? process.env.OPENAI_API_KEY;
        return { baseURL, apiKey, modelId: resolvedId };
      }

      case 'ollama': {
        const baseURL =
          overrides?.baseURL ??
          this.config.ollama?.baseURL ??
          process.env.OLLAMA_BASE_URL ??
          'http://localhost:11434/v1';
        return { baseURL, apiKey: 'ollama', modelId: resolvedId };
      }

      case 'openai-compatible': {
        if (!overrides?.baseURL) {
          throw new Error('openai-compatible provider requires a baseURL override');
        }
        return {
          baseURL: overrides.baseURL,
          apiKey: overrides.apiKey ?? 'no-key',
          modelId: resolvedId,
        };
      }

      default:
        throw new Error(
          `Unknown LLM provider: '${provider}'. ` +
            `Supported: anthropic, openai, ollama, openai-compatible`,
        );
    }
  }
}

// ── Default singleton ─────────────────────────────────────────

export const defaultModelFactory = new ModelFactory();
