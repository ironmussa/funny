/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * Keeps one runner template per (provider account, variant, server build) without
 * manual maintenance (change thread-sandboxes): builds it on demand or in the
 * background after a deploy, dedupes concurrent builds, and deletes the templates
 * THIS server made for other builds, whatever their variant, once the current one
 * is ready. Another funny server may use the same provider account, so what to
 * delete comes only from the ledger, never from a listing of the account.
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
import type { TemplateLedger } from './template-ledger.js';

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
  ledger: TemplateLedger,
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

  /** A template that is not recorded still works, but this server will never delete it. */
  const recordOwn = (accountKey: string, provider: SandboxProvider, { ref }: TemplateRef) =>
    ledger.record(accountKey, { ref, version: build.version }).orElse((error) => {
      log.warn('Runner template was not recorded: it will not be deleted', {
        namespace: 'thread-sandboxes',
        provider: provider.id,
        template: ref,
        error,
      });
      return okAsync<void, never>(undefined);
    });

  /**
   * Best effort: what could not be deleted goes back to the ledger for the next
   * time. It is forgotten first: a record left after the delete could later
   * delete a template that another server made with the same name.
   */
  const cleanupOlder = (
    accountKey: string,
    provider: SandboxProvider,
  ): ResultAsync<void, never> => {
    if (!provider.deleteTemplate) return okAsync(undefined);
    const remove = provider.deleteTemplate.bind(provider);
    const cleanupFailed = (error: string, template?: string) => {
      log.warn('Old runner template cleanup failed', {
        namespace: 'thread-sandboxes',
        provider: provider.id,
        template,
        error,
      });
      return okAsync<void, never>(undefined);
    };
    return ledger
      .list(accountKey)
      .andThen((own) =>
        ResultAsync.combine(
          own
            .filter(({ version }) => version !== build.version)
            .map((template) =>
              ledger
                .forget(accountKey, template.ref)
                .andThen(() =>
                  remove({ providerId: provider.id, ref: template.ref }).orElse(({ message }) =>
                    ledger.record(accountKey, template).andThen(() => errAsync(message)),
                  ),
                )
                .orElse((error) => cleanupFailed(error, template.ref)),
            ),
        ),
      )
      .map(() => undefined)
      .orElse((error) => cleanupFailed(error));
  };

  const buildNow = (
    accountKey: string,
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
      .andThrough((template) =>
        template.foundReady ? okAsync(undefined) : recordOwn(accountKey, provider, template),
      )
      .map(({ providerId, ref }): TemplateRef => ({ providerId, ref }));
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
        const result = await current(provider, variant)
          .andThen((ref) =>
            ref ? okAsync<TemplateRef, SandboxError>(ref) : buildNow(accountKey, provider, variant),
          )
          .andThrough(() => cleanupOlder(accountKey, provider));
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
