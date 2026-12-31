/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: port
 * @domain layer: domain
 *
 * Provider-neutral contract for per-thread sandboxes (change `thread-sandboxes`).
 *
 * A sandbox provider (Boat, E2B, Fly Machines, …) hosts ONE funny runner for
 * ONE owner (a thread, for the server). Everything outside `providers/` —
 * lifecycle, routing, backup, client — depends only on this file: provider
 * differences are expressed as declared `SandboxCapabilities` and normalized
 * `SandboxError` kinds, never by branching on the provider id.
 */

import type { SandboxVariant } from '@funny/shared/sandbox-variant';
import type { ResultAsync } from 'neverthrow';

/** States shown on the thread, whatever the provider reports. */
const NORMALIZED_SANDBOX_STATES = [
  'provisioning',
  'running',
  'stopping',
  'stopped',
  'failed',
  'lost',
] as const;

export type NormalizedSandboxState = (typeof NORMALIZED_SANDBOX_STATES)[number];

export interface SandboxSize {
  id: string;
  vcpu: number;
  memoryGb: number;
  default?: boolean;
}

/** A kind of machine a provider can run (openspec sandbox-variants). */
export interface SandboxVariantSupport {
  id: SandboxVariant;
  /** Sizes with less memory are not offered for it. */
  minMemoryGb?: number;
}

export interface SandboxCapabilities {
  /** `stop` keeps the disk and `resume` brings it back. False = ephemeral: idle means destroy. */
  stopPreservesDisk: boolean;
  /** How long a stopped disk is kept, or null if forever / not applicable. */
  stoppedRetentionMs: number | null;
  /** Provider-side lifetime cap support (auto-stop), or null when the provider has none. */
  maxLifetimeMs: number | null;
  sizes: SandboxSize[];
  /** Always includes `base`. */
  variants: SandboxVariantSupport[];
  env: { maxVars: number; maxBytes: number };
  /** Whether the template can run `funny runner pre-stop` before the provider stops the machine. */
  preStopHook: 'native' | 'none';
}

/** Opaque reference to a provider sandbox, persisted in `thread_sandboxes.provider_handle`. */
export interface SandboxHandle {
  providerId: string;
  sandboxId: string;
}

/** Provider-specific reference to the "funny runner" machine image for a server version. */
export interface TemplateRef {
  providerId: string;
  ref: string;
}

/** What a template build answers. */
export interface BuiltTemplate extends TemplateRef {
  /** Another build had finished the same template: this one made nothing. */
  foundReady?: boolean;
}

export type SandboxError =
  | { kind: 'auth'; message: string }
  | { kind: 'not-found'; message: string }
  /** The stopped disk is gone (retention elapsed): recover from the thread branch. */
  | { kind: 'expired'; message: string }
  /** An account that needs its owner (billing, activation, a plan's total): not retryable. */
  | { kind: 'quota'; message: string }
  /**
   * The plan runs no more machines at once: nothing was started, and the same
   * request can work once another machine stops. Not retried by a call: its
   * caller waits for a place (openspec factory-sandbox-capacity).
   */
  | { kind: 'full'; message: string }
  | { kind: 'rate-limited'; message: string; retryAfterMs?: number }
  | { kind: 'unavailable'; message: string; retryAfterMs?: number }
  | { kind: 'template-missing'; message: string }
  | { kind: 'unsupported'; message: string }
  | { kind: 'provider'; message: string };

export function isRetryableSandboxError(e: SandboxError): boolean {
  return e.kind === 'rate-limited' || e.kind === 'unavailable';
}

export interface CreateSandboxRequest {
  /**
   * Who the sandbox is for, used to name or label it at the provider. The
   * server passes the thread id; another host (the issue factory) its own key.
   */
  ownerKey: string;
  sizeId: string;
  /** Absent: `base`. Callers check it against `capabilities().variants` first. */
  variant?: SandboxVariant;
  /** Runner template; omitted = the provider's image of the variant (runner installed on the fly). */
  template?: TemplateRef;
  /** Enrollment bootstrap only (server URL, provisioning token, …). Never git or agent secrets. */
  env: Record<string, string>;
  lifetimeMs?: number;
  /** Same key + same request returns the same sandbox (the server uses `threadId:generation`). */
  idempotencyKey: string;
}

export interface SandboxStatus {
  state: NormalizedSandboxState;
  /** Raw provider state, for logs and debugging only. */
  providerState: string;
  detail?: string;
}

/**
 * A port of a sandbox reachable from the server (the provider's published
 * HTTPS URL), with what each request to it must carry. `url` may hold a
 * query (an access token); it is a credential and must not be logged.
 */
export interface SandboxIngress {
  url: string;
  headers: Record<string, string>;
}

export interface SandboxProvider {
  readonly id: string;
  capabilities(): SandboxCapabilities;
  validate(): ResultAsync<{ accountLabel: string }, SandboxError>;
  /** The runner template of a server build and variant (absent: `base`). */
  resolveTemplate(
    serverVersion: string,
    variant?: SandboxVariant,
  ): ResultAsync<TemplateRef, SandboxError>;
  create(req: CreateSandboxRequest): ResultAsync<SandboxHandle, SandboxError>;
  status(handle: SandboxHandle): ResultAsync<SandboxStatus, SandboxError>;
  /** Only meaningful when `capabilities().stopPreservesDisk`; otherwise returns `unsupported`. */
  stop(handle: SandboxHandle): ResultAsync<void, SandboxError>;
  resume(handle: SandboxHandle, opts?: { lifetimeMs?: number }): ResultAsync<void, SandboxError>;
  /** Only when `capabilities().maxLifetimeMs` is set; otherwise returns `unsupported`. */
  extendLifetime(handle: SandboxHandle, lifetimeMs: number): ResultAsync<void, SandboxError>;
  /** Idempotent: destroying a missing sandbox succeeds. */
  destroy(handle: SandboxHandle): ResultAsync<void, SandboxError>;
  /** Run a shell command in a running sandbox (writing its env file, starting the runner). */
  exec(
    handle: SandboxHandle,
    command: string,
    opts?: { timeoutMs?: number },
  ): ResultAsync<ExecResult, SandboxError>;
  /**
   * Write `content` to `path` (in the sandbox user's home) of a running sandbox,
   * outside any command: a provider that records commands does not record it.
   * Optional: without it, files are written with `exec`.
   */
  writeFile?(handle: SandboxHandle, path: string, content: string): ResultAsync<void, SandboxError>;
  /**
   * Keep a sandbox awake for as long as its runner runs; called once the
   * runner is started (`resume` does it itself). Optional: only for a provider
   * that suspends a machine it sees as idle, which a quiet runner is.
   */
  keepAwake?(handle: SandboxHandle): ResultAsync<void, SandboxError>;
  /**
   * Publish `port` of a running sandbox on an HTTPS URL that only the server
   * can use (WebSockets included). Idempotent per sandbox and port; each call
   * returns usable credentials, rotating them when the provider cannot show
   * them again. Optional: without it the sandbox runner must reach a public
   * server URL (reverse runner link, `runner-link.ts`).
   */
  exposePort?(handle: SandboxHandle, port: number): ResultAsync<SandboxIngress, SandboxError>;
  /**
   * Build the runner template for `serverVersion` by running `installScript`
   * (with `scriptEnv`) on a throwaway machine and saving it. Optional: providers
   * without it need their template built out of band.
   */
  buildTemplate?(req: TemplateBuildRequest): ResultAsync<BuiltTemplate, SandboxError>;
  /** Idempotent: deleting a missing template succeeds. */
  deleteTemplate?(template: TemplateRef): ResultAsync<void, SandboxError>;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface TemplateBuildRequest {
  serverVersion: string;
  /** Absent: `base`. */
  variant?: SandboxVariant;
  /** What the variant's machine needs, run before `installScript` as a command of its own. */
  variantScript?: string;
  installScript: string;
  scriptEnv: Record<string, string>;
  signal?: AbortSignal;
}

/** What the provider declares for a variant, or undefined when it cannot run it. */
export function variantSupport(
  caps: SandboxCapabilities,
  variant: SandboxVariant,
): SandboxVariantSupport | undefined {
  return caps.variants.find((v) => v.id === variant);
}

/**
 * Picks the size to use among those that fit the variant: the requested one if
 * declared, else the provider's default.
 */
export function resolveSandboxSize(
  caps: SandboxCapabilities,
  requested?: string,
  variant: SandboxVariant = 'base',
): SandboxSize | undefined {
  const minMemoryGb = variantSupport(caps, variant)?.minMemoryGb ?? 0;
  const sizes = caps.sizes.filter((s) => s.memoryGb >= minMemoryGb);
  if (requested) return sizes.find((s) => s.id === requested);
  return sizes.find((s) => s.default) ?? sizes[0];
}

/** Checks a create-time env against the provider's declared limits. */
export function fitsEnvLimits(caps: SandboxCapabilities, env: Record<string, string>): boolean {
  const entries = Object.entries(env);
  if (entries.length > caps.env.maxVars) return false;
  const bytes = entries.reduce(
    (sum, [k, v]) => sum + Buffer.byteLength(k) + Buffer.byteLength(v),
    0,
  );
  return bytes <= caps.env.maxBytes;
}
