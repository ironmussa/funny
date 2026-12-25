/**
 * The model and the effort of an ACP session: the options the agent advertises
 * and the requests that select one. A choice the agent does not take leaves its
 * own default in place.
 */
import type { ProviderManifest } from '@funny/shared/provider-manifest';

import type { DebugLogger } from '../debug.js';
import {
  findSelectConfigOption,
  type ACPAgentContext,
  type ACPMethods,
  type ACPSessionConfigOptions,
  type ModelFallbackDetail,
  type SelectConfigOption,
} from './generic-acp-helpers.js';
import type { ClaudeProcessOptions } from './types.js';

/** How the process shows the user what could not be selected. */
interface SessionOptionsView {
  showNotice: (text: string) => void;
  showError: (text: string) => void;
  describeError: (cause: unknown) => string;
}

export class ACPSessionOptions {
  /**
   * The agent's "model" select config option (ACP 0.26+ replaced the dedicated
   * `unstable_setSessionModel` method with the generic session-config-option
   * mechanism): its `configId` and the selectable value ids.
   */
  private model: SelectConfigOption | null = null;
  /** The agent's reasoning-effort option (`category: 'thought_level'`). */
  private thoughtLevel: SelectConfigOption | null = null;
  /** True once a model-selection fallback has been surfaced to the user this process. */
  private fallbackNotified = false;

  constructor(
    private readonly manifest: ProviderManifest,
    private readonly requested: Pick<ClaudeProcessOptions, 'model' | 'effort'>,
    private readonly dlog: DebugLogger,
    private readonly view: SessionOptionsView,
  ) {}

  /** Record the options of a session response or update; an absent one is null. */
  capture(configOptions: ACPSessionConfigOptions): void {
    this.model = findSelectConfigOption(configOptions, 'model');
    this.thoughtLevel = findSelectConfigOption(configOptions, 'thought_level');
  }

  /**
   * Record a model-selection fallback: keep the existing debug warn (for log
   * greppability) AND surface it to the user once per process as a visible
   * notice. Without the visible half, asking for model X and silently getting
   * the provider default is indistinguishable from the model being honored.
   */
  private notifyFallback(
    requestedModel: string,
    logMessage: string,
    detail: ModelFallbackDetail = {},
  ): void {
    this.dlog.warn(logMessage, { modelId: requestedModel, ...detail });
    if (this.fallbackNotified) return;
    this.fallbackNotified = true;
    this.view.showNotice(
      `Requested model \`${requestedModel}\` could not be applied to ${this.manifest.label} ` +
        `via ACP — running on the provider's configured default model instead.`,
    );
  }

  /**
   * Select the requested model after session setup, per the manifest's
   * `setModel` strategy. Skips the sentinel `default` (= the provider's
   * configured default). For `modelVia: 'cli-arg'` (gemini) the model is
   * already on the launch args — nothing to do here.
   */
  async applyModel(
    agent: ACPAgentContext,
    methods: ACPMethods,
    sessionId: string | null,
  ): Promise<void> {
    if (this.manifest.modelVia !== 'acp-method' || !this.manifest.setModel) return;
    const requestedModel = this.requested.model;
    if (!requestedModel || requestedModel === 'default' || !sessionId) return;

    const declaredMethod = this.manifest.setModel.method;
    try {
      // opencode implements the raw method without advertising the capability.
      if (declaredMethod === 'session/set_model') {
        await agent.request('session/set_model', {
          sessionId,
          modelId: requestedModel,
        });
        this.dlog.info('model selected', { via: 'session/set_model', modelId: requestedModel });
        return;
      }

      // ACP 0.26+ removed the dedicated `unstable_setSessionModel` method —
      // the model is now a `category: 'model'` session config option set via
      // `session/set_config_option`. Use it when the agent advertised one.
      if (this.model) {
        const { configId, valueIds } = this.model;
        if (valueIds.size > 0 && !valueIds.has(requestedModel)) {
          this.notifyFallback(
            requestedModel,
            'requested model not offered by agent — using provider default',
            { available: [...valueIds] },
          );
          return;
        }
        await agent.request(methods.agent.session.setConfigOption, {
          sessionId,
          configId,
          value: requestedModel,
        });
        this.dlog.info('model selected', {
          via: 'setSessionConfigOption',
          configId,
          modelId: requestedModel,
        });
        return;
      }

      this.notifyFallback(
        requestedModel,
        'no model-selection method on ACP connection — using provider default',
      );
    } catch (e) {
      this.notifyFallback(requestedModel, 'set-model failed — falling back to provider default', {
        // SAFETY: ACP SDK rejections are Error instances or JSON-RPC error objects
        // with `message`; the value is only logged, so a missing one is undefined.
        error: (e as Error)?.message,
      });
    }
  }

  /** Select the requested effort, when the agent offers it. */
  async applyEffort(
    agent: ACPAgentContext,
    methods: ACPMethods,
    sessionId: string | null,
  ): Promise<void> {
    if (!sessionId || !this.requested.effort) return;
    if (!this.thoughtLevel) return;

    const requestedEffort = this.requested.effort === 'max' ? 'xhigh' : this.requested.effort;
    const { configId, valueIds } = this.thoughtLevel;
    if (valueIds.size > 0 && !valueIds.has(requestedEffort)) {
      this.dlog.warn('thought level not offered by agent — using provider default', {
        requestedEffort,
        available: [...valueIds],
      });
      return;
    }

    try {
      await agent.request(methods.agent.session.setConfigOption, {
        sessionId,
        configId,
        value: requestedEffort,
      });
      this.dlog.info('thought level selected', {
        via: 'setSessionConfigOption',
        configId,
        effort: requestedEffort,
      });
    } catch (e) {
      this.view.showError(
        `**${this.manifest.label}:** unable to set thought level "${requestedEffort}" — ${this.view.describeError(e)}`,
      );
    }
  }
}
