/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * Keeps one runner template per (provider account, variant, server build) without
 * manual maintenance (change thread-sandboxes): builds it on demand or in the
 * background after a deploy, dedupes concurrent builds, and deletes templates of
 * older builds, whatever their variant, once a new one is ready.
 */

import type { SandboxVariant } from '@funny/shared/sandbox-variant';
import { errAsync, okAsync, ResultAsync, type Result } from 'neverthrow';

import {
  variantSupport,
  type SandboxError,
  type SandboxProvider,
  type TemplateRef,
} from './contract.js';
import { resolveObservability, type SandboxObservability } from './observability.js';
import type { RunnerBuild } from './runner-build.js';
import { runnerCommandsFor } from './runner-commands.js';
import { runnerInstallEnv } from './runner-install-script.js';

export interface RunnerTemplateManager {
  /** The ready template of this build, or null when none is ready yet. Never builds. */
  current(
    provider: SandboxProvider,
    variant: SandboxVariant,
  ): ResultAsync<TemplateRef | null, SandboxError>;
  /**
   * The ready template of this build, building it when missing. `accountKey`
   * identifies the provider account (e.g. the connection id); concurrent calls
   * with the same key and variant share one build.
   */
  ensure(
    accountKey: string,
    provider: SandboxProvider,
    variant: SandboxVariant,
  ): ResultAsync<TemplateRef, SandboxError>;
  isBuilding(accountKey: string, variant: SandboxVariant): boolean;
}

/** Errors meaning the account cannot hold templates right now (not transient). */
const TEMPLATES_UNAVAILABLE = new Set<SandboxError['kind']>(['unsupported', 'quota']);
const UNAVAILABLE_TTL_MS = 60 * 60 * 1000;

export function createRunnerTemplateManager(
  build: RunnerBuild,
  observability?: SandboxObservability,
): RunnerTemplateManager {
  const { log, metric } = resolveObservability(observability);
  const inFlight = new Map<string, Promise<Result<TemplateRef, SandboxError>>>();

  const keyOf = (accountKey: string, variant: SandboxVariant) =>
    `${accountKey}:${variant}:${build.version}`;

  const current = (provider: SandboxProvider, variant: SandboxVariant) =>
    provider
      .resolveTemplate(build.version, variant)
      .map((ref): TemplateRef | null => ref)
      .orElse((error) =>
        error.kind === 'template-missing'
          ? okAsync<TemplateRef | null, SandboxError>(null)
          : errAsync<TemplateRef | null, SandboxError>(error),
      );

  /** Best effort: a failed cleanup never fails the build that triggered it. */
  const cleanupOlder = (provider: SandboxProvider) => {
    if (!provider.listStaleTemplates || !provider.deleteTemplate) return okAsync(undefined);
    const remove = provider.deleteTemplate.bind(provider);
    return provider
      .listStaleTemplates(build.version)
      .andThen((templates) => ResultAsync.combine(templates.map((t) => remove(t))))
      .map(() => undefined)
      .orElse((error) => {
        log.warn('Old runner template cleanup failed', {
          namespace: 'thread-sandboxes',
          provider: provider.id,
          error: error.message,
        });
        return okAsync(undefined);
      });
  };

  const buildNow = (
    provider: SandboxProvider,
    variant: SandboxVariant,
  ): ResultAsync<TemplateRef, SandboxError> => {
    if (!variantSupport(provider.capabilities(), variant)) {
      return errAsync({
        kind: 'unsupported',
        message: `${provider.id} has no ${variant} sandboxes`,
      });
    }
    if (!provider.buildTemplate) {
      return errAsync({
        kind: 'unsupported',
        message: `${provider.id} cannot build runner templates`,
      });
    }
    const commands = runnerCommandsFor(variant);
    const startedAt = Date.now();
    log.info('Building runner template', {
      namespace: 'thread-sandboxes',
      provider: provider.id,
      variant,
      version: build.version,
    });
    return provider
      .buildTemplate({
        serverVersion: build.version,
        variant,
        variantScript: commands.variantScript,
        installScript: commands.installScript,
        scriptEnv: runnerInstallEnv(build, { buildNative: true }),
      })
      .andTee(() =>
        metric('thread_sandboxes.template_build_ms', Date.now() - startedAt, {
          type: 'gauge',
          unit: 'ms',
          attributes: { provider: provider.id, variant },
        }),
      )
      .andThrough(() => cleanupOlder(provider));
  };

  /** Accounts that cannot hold templates (plan limits): skip rebuild attempts for a while. */
  const unavailable = new Map<string, { error: SandboxError; until: number }>();

  return {
    current,
    isBuilding: (accountKey, variant) => inFlight.has(keyOf(accountKey, variant)),
    ensure(accountKey, provider, variant) {
      const key = keyOf(accountKey, variant);
      const blocked = unavailable.get(key);
      if (blocked && blocked.until > Date.now()) return errAsync(blocked.error);
      const pending = inFlight.get(key);
      if (pending) return new ResultAsync(pending);
      const run = (async () => {
        const result = await current(provider, variant).andThen((ref) =>
          ref ? okAsync<TemplateRef, SandboxError>(ref) : buildNow(provider, variant),
        );
        inFlight.delete(key);
        if (result.isErr()) {
          log.warn('Runner template is not ready', {
            namespace: 'thread-sandboxes',
            provider: provider.id,
            variant,
            version: build.version,
            kind: result.error.kind,
            error: result.error.message,
          });
        }
        if (result.isErr() && TEMPLATES_UNAVAILABLE.has(result.error.kind)) {
          unavailable.set(key, { error: result.error, until: Date.now() + UNAVAILABLE_TTL_MS });
          log.warn('Runner templates unavailable for this provider account', {
            namespace: 'thread-sandboxes',
            provider: provider.id,
            variant,
            reason: result.error.message,
          });
        }
        return result;
      })();
      inFlight.set(key, run);
      return new ResultAsync(run);
    },
  };
}
