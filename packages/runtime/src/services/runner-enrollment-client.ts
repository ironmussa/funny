import { retryAsync, sleep as effectSleep } from '@funny/shared/async';
import { deriveRunnerForwardingKey } from '@funny/shared/auth/runner-keys';
import type { RunnerRegisterResponse } from '@funny/shared/runner-protocol';

import { log } from '../lib/logger.js';
import { resolveRunnerForwardingKey } from '../lib/runner-keys.js';
import {
  clearRunnerCredentials,
  loadRunnerCredentials,
  saveRunnerCredentials,
  type RunnerCredentials,
} from './runner-credentials.js';
import { enrollRunner } from './runner-enrollment.js';

export interface RunnerEnrollmentSession {
  runnerId: string;
  token: string;
  /**
   * This runner's forwarding key `K_r` (security H1): derived from an
   * operator-supplied root secret, or delivered by the server. Null when the
   * runner has neither (proxied requests then fail closed).
   */
  forwardingKey: string | null;
  /** The owning user (security H7), or null when unknown. */
  ownerUserId: string | null;
}

export interface RunnerAdvertisement {
  name: string;
  hostname: string;
  os: string;
  publicMediaUrl?: string;
  providers: unknown;
  activeBuiltins: string[];
  availableProviders: string[];
  unavailableModels?: { model: string; needs: string }[];
}

export interface RunnerEnrollmentClientDependencies {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  enroll(serverUrl: string): ReturnType<typeof enrollRunner>;
  loadCredentials(serverUrl: string): RunnerCredentials | null;
  saveCredentials(credentials: RunnerCredentials): void;
  clearCredentials(): void;
  sleep(ms: number): Promise<void>;
  env: Record<string, string | undefined>;
  /** The clock of the rejection grace (`REJECTION_GRACE_MS`); `Date.now` by default. */
  now?: () => number;
}

/**
 * How long the server must keep rejecting stored credentials before the runner
 * drops them and asks for a new device link. A single 401 is not enough: in
 * production a runner deployed at the same second as the server got one 401
 * from its heartbeat, deleted its credentials, and stayed unlinked until a
 * person approved a new code by hand.
 */
export const REJECTION_GRACE_MS = 2 * 60 * 1000;
/** How long an advertisement outside registration may take before it is given up. */
const ADVERTISE_TIMEOUT_MS = 5_000;

const defaultDependencies: RunnerEnrollmentClientDependencies = {
  fetch: (input, init) => fetch(input, init),
  enroll: enrollRunner,
  loadCredentials: loadRunnerCredentials,
  saveCredentials: saveRunnerCredentials,
  clearCredentials: clearRunnerCredentials,
  sleep: (ms) => effectSleep(ms),
  env: process.env,
};

/** Internal retry signal: registration did not yield a session yet. */
/** HTTP header names to values for a request to the central server. */
interface RequestHeaders {
  [name: string]: string;
}

class RegistrationRetry extends Error {
  constructor(readonly reenrolled: boolean) {
    super('Runner registration did not yield a session');
  }
}

/** Owns runner HTTP registration, credential resume, and device-link bootstrap. */
export class RunnerEnrollmentClient {
  private session: RunnerEnrollmentSession | null = null;
  /** When the server first rejected the stored credentials, in this run of rejections. */
  private rejectedSince: number | null = null;
  /** Whether this client already tried to register: then a stored key is resumed as is. */
  private registeredThisBootstrap = false;
  /** Stored credentials were set aside to register with the root secret instead. */
  private skippedStoredKey = false;

  constructor(
    readonly serverUrl: string,
    private readonly advertisement: () => Promise<RunnerAdvertisement>,
    private readonly dependencies: RunnerEnrollmentClientDependencies = defaultDependencies,
  ) {}

  clearSession(): void {
    this.session = null;
  }

  async bootstrap(): Promise<RunnerEnrollmentSession> {
    await this.maybeEnroll();
    return retryAsync(() => this.bootstrapAttempt(), {
      while: (error) => error instanceof RegistrationRetry,
      // Re-enrollment already did its slow work; retry registration immediately.
      delayMs: (retry, error) =>
        error instanceof RegistrationRetry && error.reenrolled ? 0 : Math.min(2000 * retry, 15_000),
      onRetry: (error, retry, delayMs) => {
        if (error instanceof RegistrationRetry && error.reenrolled) return;
        log.warn(`Registration failed, retrying in ${delayMs / 1000}s (attempt ${retry})`, {
          namespace: 'runner',
        });
      },
      sleep: (ms) => this.dependencies.sleep(ms),
    });
  }

  private async bootstrapAttempt(): Promise<RunnerEnrollmentSession> {
    const resumed = await this.resumeSession();
    if (resumed) return resumed;

    this.registeredThisBootstrap = true;
    const registered = await this.register();
    if (registered.session) return registered.session;

    if (registered.authFailed && this.skippedStoredKey) {
      // The root secret is the stale one, not the stored key: keep the stored
      // credentials (resumed on the next attempt) rather than enroll again.
      this.skippedStoredKey = false;
      log.warn('Server rejected the root secret — resuming the stored runner credentials', {
        namespace: 'runner',
      });
      throw new RegistrationRetry(true);
    }
    if (registered.authFailed) {
      log.warn(
        'Server rejected runner credentials (401/403) — falling back to device-link enrollment',
        { namespace: 'runner' },
      );
      this.dependencies.clearCredentials();
      await this.enrollAndPersist();
      throw new RegistrationRetry(true);
    }
    throw new RegistrationRetry(false);
  }

  private async centralFetch(
    path: string,
    options: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> } = {},
  ): Promise<Response> {
    const headers: RequestHeaders = {
      'Content-Type': 'application/json',
      ...options.headers,
    };
    if (this.session?.token) headers.Authorization = `Bearer ${this.session.token}`;
    // Only an operator-provisioned runner holds the root secret. Enrolled
    // runners authenticate with their bearer; their per-runner key is never
    // accepted by the server as `X-Runner-Auth` (security H1).
    if (this.dependencies.env.RUNNER_AUTH_SECRET) {
      headers['X-Runner-Auth'] = this.dependencies.env.RUNNER_AUTH_SECRET;
    }
    return this.dependencies.fetch(`${this.serverUrl}${path}`, { ...options, headers });
  }

  private async register(): Promise<{
    session: RunnerEnrollmentSession | null;
    authFailed: boolean;
  }> {
    try {
      const res = await this.centralFetch('/api/runners/register', {
        method: 'POST',
        headers: this.registrationHeaders(),
        body: JSON.stringify(await this.advertisement()),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        log.error('Failed to register with central server', {
          namespace: 'runner',
          status: res.status,
          body,
        });
        return { session: null, authFailed: res.status === 401 || res.status === 403 };
      }

      // SAFETY: unchecked; a 2xx from the server's POST /api/runners/register
      // answers a RunnerRegisterResponse. A missing field reaches makeSession
      // as undefined, as it always has.
      const data = (await res.json()) as RunnerRegisterResponse;
      const session = this.makeSession({
        runnerId: data.runnerId,
        token: data.token,
        forwardingKey: data.forwardingKey,
        ownerUserId: data.ownerUserId,
      });
      this.session = session;
      try {
        const heartbeat = await this.verifyHeartbeat();
        if (heartbeat === 'missing') {
          this.session = null;
          return { session: null, authFailed: false };
        }
      } catch {
        // Registration heartbeat verification is best-effort. The activated
        // gRPC connection is the authoritative readiness signal.
      }
      this.dependencies.saveCredentials({
        serverUrl: this.serverUrl,
        runnerId: data.runnerId,
        token: data.token,
        forwardingKey: data.forwardingKey || undefined,
        ownerUserId: data.ownerUserId || undefined,
      });
      log.info('Registered with central server', {
        namespace: 'runner',
        runnerId: data.runnerId,
        transport: 'grpc-v2',
      });
      return { session: { ...session }, authFailed: false };
    } catch (error) {
      log.error('Failed to connect to central server', { namespace: 'runner', error });
      return { session: null, authFailed: false };
    }
  }

  private async resumeSession(): Promise<RunnerEnrollmentSession | null> {
    const loaded = this.dependencies.loadCredentials(this.serverUrl);
    if (!loaded) return null;
    const credentials = this.migrateLegacyCredentials(loaded);
    if (this.storedKeyIsFromAnotherRootSecret(credentials)) return null;
    this.session = this.makeSession(credentials);
    try {
      const result = await this.verifyHeartbeat();
      if (result === 'ok') {
        this.rejectedSince = null;
        log.info('Resumed runner session from stored credentials', {
          namespace: 'runner',
          runnerId: credentials.runnerId,
        });
        return { ...this.session };
      }
      if (result === 'rejected' || result === 'missing') this.rejected(result);
    } catch (error) {
      // A rejection inside its grace: retry with the credentials, never register without them.
      if (error instanceof RegistrationRetry) throw error;
      log.warn('Session resume failed (network) — falling back to registration', {
        namespace: 'runner',
        error: String(error),
      });
    }
    this.session = null;
    return null;
  }

  /**
   * An operator-provisioned runner whose stored key was not derived from its
   * current root secret (the local all-in-one `funny` used to mint a new
   * secret per start). Resuming would keep that key, the heartbeat would still
   * pass on the bearer token, and every proxied request would get a silent 401.
   * Register instead, unless this bootstrap already tried. If the server
   * refuses the root secret, the secret is the stale one (an enrolled runner
   * with an old secret in its environment): the stored credentials are then
   * resumed as they are, never dropped for a new device link.
   */
  private storedKeyIsFromAnotherRootSecret(credentials: RunnerCredentials): boolean {
    const rootSecret = this.dependencies.env.RUNNER_AUTH_SECRET;
    if (!rootSecret || !credentials.forwardingKey || this.registeredThisBootstrap) return false;
    if (credentials.forwardingKey === deriveRunnerForwardingKey(rootSecret, credentials.runnerId)) {
      return false;
    }
    this.skippedStoredKey = true;
    log.warn('Stored runner key does not match the root secret — registering again', {
      namespace: 'runner',
      runnerId: credentials.runnerId,
    });
    return true;
  }

  /**
   * The server refused the stored credentials: keep them and try again (a
   * server still starting answers this too), and drop them only once it has
   * kept refusing for `REJECTION_GRACE_MS`. Until then the runner does not
   * register without them, which would start a device link.
   */
  private rejected(result: 'rejected' | 'missing'): void {
    const now = (this.dependencies.now ?? Date.now)();
    this.rejectedSince ??= now;
    if (now - this.rejectedSince < REJECTION_GRACE_MS) {
      log.warn('Server rejected the stored runner credentials — keeping them and retrying', {
        namespace: 'runner',
        result,
        rejectedForMs: now - this.rejectedSince,
      });
      this.session = null;
      throw new RegistrationRetry(false);
    }
    log.warn('Server kept rejecting the stored runner credentials — dropping them', {
      namespace: 'runner',
      result,
    });
    this.rejectedSince = null;
    this.dependencies.clearCredentials();
  }

  /**
   * Send the current advertisement now. The server otherwise learns the
   * runner's providers when it connects, so a provider installed or toggled
   * while it runs would stay unknown to the model picker until a restart.
   * Best effort: false when there is no session or the server did not accept it.
   */
  async advertise(): Promise<boolean> {
    if (!this.session) return false;
    try {
      return (await this.verifyHeartbeat(AbortSignal.timeout(ADVERTISE_TIMEOUT_MS))) === 'ok';
    } catch {
      return false;
    }
  }

  private async verifyHeartbeat(
    signal?: AbortSignal,
  ): Promise<'ok' | 'rejected' | 'missing' | 'unexpected'> {
    const { providers, activeBuiltins, availableProviders, unavailableModels } =
      await this.advertisement();
    const res = await this.centralFetch('/api/runners/heartbeat', {
      method: 'POST',
      signal,
      body: JSON.stringify({
        activeThreadIds: [],
        providers,
        activeBuiltins,
        availableProviders,
        unavailableModels,
      }),
    });
    if (res.ok) return 'ok';
    if (res.status === 401) return 'rejected';
    if (res.status === 404) return 'missing';
    return 'unexpected';
  }

  /**
   * Credential for `POST /api/runners/register`: a sandbox provisioning token
   * (thread-sandboxes, single-use, minted by the server) or a user invite token.
   */
  private registrationHeaders(): RequestHeaders {
    const { RUNNER_PROVISION_TOKEN, RUNNER_INVITE_TOKEN } = this.dependencies.env;
    if (RUNNER_PROVISION_TOKEN) return { 'X-Runner-Provision-Token': RUNNER_PROVISION_TOKEN };
    if (RUNNER_INVITE_TOKEN) return { 'X-Runner-Invite-Token': RUNNER_INVITE_TOKEN };
    return {};
  }

  private async maybeEnroll(): Promise<void> {
    const { RUNNER_PROVISION_TOKEN, RUNNER_INVITE_TOKEN, RUNNER_AUTH_SECRET } =
      this.dependencies.env;
    if (RUNNER_PROVISION_TOKEN || RUNNER_INVITE_TOKEN || RUNNER_AUTH_SECRET) return;
    if (this.dependencies.loadCredentials(this.serverUrl)) return;
    log.info('No runner credentials found — starting device-link enrollment', {
      namespace: 'runner',
    });
    await this.enrollAndPersist();
  }

  private async enrollAndPersist(): Promise<void> {
    const credentials = await this.dependencies.enroll(this.serverUrl);
    // Security M8: the key stays in module state / the 0600 credentials file —
    // it is never written into process.env, so children cannot inherit it.
    this.dependencies.saveCredentials({
      serverUrl: this.serverUrl,
      runnerId: credentials.runnerId,
      token: credentials.token,
      forwardingKey: credentials.forwardingKey || undefined,
      ownerUserId: credentials.ownerUserId || undefined,
    });
    this.session = this.makeSession(credentials);
  }

  private makeSession(input: {
    runnerId: string;
    token: string;
    forwardingKey?: string | null;
    ownerUserId?: string | null;
  }): RunnerEnrollmentSession {
    return {
      runnerId: input.runnerId,
      token: input.token,
      forwardingKey: resolveRunnerForwardingKey({
        runnerId: input.runnerId,
        rootSecret: this.dependencies.env.RUNNER_AUTH_SECRET,
        forwardingKey: input.forwardingKey,
      }),
      ownerUserId: input.ownerUserId || null,
    };
  }

  /**
   * Pre-H1 enrollments persisted the deployment-wide RUNNER_AUTH_SECRET as
   * `forwardedSecret`. Convert it to this runner's own key and rewrite the
   * file without it, so the root secret no longer sits on disk here.
   */
  private migrateLegacyCredentials(credentials: RunnerCredentials): RunnerCredentials {
    if (!credentials.forwardedSecret) return credentials;
    const { forwardedSecret, ...rest } = credentials;
    const migrated: RunnerCredentials = {
      ...rest,
      forwardingKey:
        rest.forwardingKey || deriveRunnerForwardingKey(forwardedSecret, rest.runnerId),
    };
    this.dependencies.saveCredentials(migrated);
    log.info('Migrated legacy runner credentials to a per-runner forwarding key', {
      namespace: 'runner',
      runnerId: rest.runnerId,
    });
    return migrated;
  }
}
