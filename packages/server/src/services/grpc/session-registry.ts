import type { RunnerPresencePort } from '../runner-ports.js';
import { observeRunnerGrpc } from './transport-observability.js';

export type RunnerGrpcSessionEndReason =
  | 'heartbeat-expired'
  | 'session-closed'
  | 'server-shutdown'
  | 'runner-deleted'
  | 'account-suspended';

export interface RunnerGrpcSessionConnection {
  invalidate(
    reason:
      | 'heartbeat-expired'
      | 'session-replaced'
      | 'server-shutdown'
      | 'runner-deleted'
      | 'account-suspended',
  ): void;
}

export interface RunnerGrpcSessionRegistryOptions {
  heartbeatTimeoutMs: number;
  initialEpoch?: bigint;
  onAvailable?: (runnerId: string, epoch: bigint, userId: string | null) => void | Promise<void>;
  onHeartbeat?: (runnerId: string, epoch: bigint, userId: string | null) => void | Promise<void>;
  onUnavailable?: (
    runnerId: string,
    epoch: bigint,
    reason: RunnerGrpcSessionEndReason,
    userId: string | null,
  ) => void | Promise<void>;
  onTransitionError?: (cause: unknown, runnerId: string) => void | Promise<void>;
}

interface ActiveSession {
  epoch: bigint;
  /** When this session became the runner's active one (server clock, ISO). */
  activatedAt: string;
  userId: string | null;
  connection: RunnerGrpcSessionConnection;
  heartbeatTimer: ReturnType<typeof setTimeout>;
}

/** How long a deleted runner is remembered: far longer than any hello takes. */
const REVOKED_RUNNER_MEMORY_MS = 60 * 60 * 1000;

/**
 * Owns the single active gRPC control session for each authenticated runner.
 * Replacement is synchronous: the new epoch becomes authoritative before the
 * displaced connection is invalidated, so its cleanup cannot mark the new
 * session unavailable.
 */
export class RunnerGrpcSessionRegistry implements RunnerPresencePort {
  private readonly active = new Map<string, ActiveSession>();
  private readonly runnersByUser = new Map<string, Set<string>>();
  private readonly transitions = new Map<string, Promise<void>>();
  /**
   * Runners whose row was deleted, with when: a hello that was already past
   * authentication when the row went must not open a session afterwards.
   * Runner ids are never reused, so an entry only has to outlive a hello.
   */
  private readonly revoked = new Map<string, number>();
  private nextEpoch: bigint;

  constructor(private readonly options: RunnerGrpcSessionRegistryOptions) {
    this.nextEpoch = options.initialEpoch ?? 0n;
  }

  activate(
    runnerId: string,
    connection: RunnerGrpcSessionConnection,
    userId: string | null = null,
  ): bigint {
    const previous = this.active.get(runnerId);
    const epoch = ++this.nextEpoch;
    const session: ActiveSession = {
      epoch,
      activatedAt: new Date().toISOString(),
      userId,
      connection,
      heartbeatTimer: this.createHeartbeatTimer(runnerId, epoch),
    };

    if (previous) this.removeFromUserIndex(runnerId, previous.userId);
    this.active.set(runnerId, session);
    this.addToUserIndex(runnerId, userId);
    if (previous) {
      clearTimeout(previous.heartbeatTimer);
      previous.connection.invalidate('session-replaced');
      observeRunnerGrpc({
        event: 'session-replaced',
        streamClass: 'control',
        status: 'replaced',
        runnerId,
        sessionEpoch: epoch,
        reconnectReason: 'session-replaced',
      });
    }
    this.enqueue(runnerId, () => this.options.onAvailable?.(runnerId, epoch, userId));
    return epoch;
  }

  heartbeat(runnerId: string, epoch: bigint): boolean {
    const session = this.active.get(runnerId);
    if (!session || session.epoch !== epoch) return false;

    clearTimeout(session.heartbeatTimer);
    session.heartbeatTimer = this.createHeartbeatTimer(runnerId, epoch);
    this.enqueue(runnerId, () => this.options.onHeartbeat?.(runnerId, epoch, session.userId));
    return true;
  }

  deactivate(
    runnerId: string,
    epoch: bigint,
    reason: RunnerGrpcSessionEndReason = 'session-closed',
  ): boolean {
    const session = this.active.get(runnerId);
    if (!session || session.epoch !== epoch) return false;

    this.active.delete(runnerId);
    this.removeFromUserIndex(runnerId, session.userId);
    clearTimeout(session.heartbeatTimer);
    this.enqueue(runnerId, () =>
      this.options.onUnavailable?.(runnerId, epoch, reason, session.userId),
    );
    return true;
  }

  /**
   * End the session of a runner whose row was deleted, whatever its epoch. Its
   * open streams stop being active at once (every operation checks `isActive`),
   * so a removed runner keeps no access through a stream it opened before.
   */
  revoke(runnerId: string): boolean {
    // Remembered even without a session: a hello still on its way is refused.
    this.revoked.set(runnerId, Date.now());
    return this.end(runnerId, 'runner-deleted');
  }

  /**
   * End the session of a runner whose owner was banned. Not remembered like a
   * deleted one: the row stays, authentication refuses it while the ban holds,
   * and it may connect again once the ban is over.
   */
  suspend(runnerId: string): boolean {
    return this.end(runnerId, 'account-suspended');
  }

  private end(runnerId: string, reason: 'runner-deleted' | 'account-suspended'): boolean {
    const session = this.active.get(runnerId);
    if (!session) return false;

    this.active.delete(runnerId);
    this.removeFromUserIndex(runnerId, session.userId);
    clearTimeout(session.heartbeatTimer);
    this.enqueue(runnerId, () =>
      this.options.onUnavailable?.(runnerId, session.epoch, reason, session.userId),
    );
    session.connection.invalidate(reason);
    return true;
  }

  /**
   * Whether the runner's row was deleted (`revoke`), with or without a session
   * then. Checked right before `activate`, with no await between the two, so a
   * hello that waited while the row went opens no session.
   */
  isRevoked(runnerId: string): boolean {
    const cutoff = Date.now() - REVOKED_RUNNER_MEMORY_MS;
    for (const [id, at] of this.revoked) if (at < cutoff) this.revoked.delete(id);
    return this.revoked.has(runnerId);
  }

  isActive(runnerId: string, epoch: bigint): boolean {
    return this.active.get(runnerId)?.epoch === epoch;
  }

  /** When the runner's active session began, or null without one. */
  activeSince(runnerId: string): string | null {
    return this.active.get(runnerId)?.activatedAt ?? null;
  }

  activeEpoch(runnerId: string): bigint | null {
    return this.active.get(runnerId)?.epoch ?? null;
  }

  // Synchronous reads for the transport itself (same process as the sessions).
  hasSession(runnerId: string): boolean {
    return this.active.has(runnerId);
  }

  userHasSession(userId: string): boolean {
    return (this.runnersByUser.get(userId)?.size ?? 0) > 0;
  }

  sessionOwner(runnerId: string): string | null {
    return this.active.get(runnerId)?.userId ?? null;
  }

  // RunnerPresencePort.
  async isAvailable(runnerId: string): Promise<boolean> {
    return this.hasSession(runnerId);
  }

  async userHasAvailableRunner(userId: string): Promise<boolean> {
    return this.userHasSession(userId);
  }

  async userIdForRunner(runnerId: string): Promise<string | null> {
    return this.sessionOwner(runnerId);
  }

  async availableRunnerCount(): Promise<number> {
    return this.active.size;
  }

  closeAll(reason: 'server-shutdown' = 'server-shutdown'): void {
    for (const [runnerId, session] of this.active) {
      this.active.delete(runnerId);
      this.removeFromUserIndex(runnerId, session.userId);
      clearTimeout(session.heartbeatTimer);
      this.enqueue(runnerId, () =>
        this.options.onUnavailable?.(runnerId, session.epoch, reason, session.userId),
      );
      session.connection.invalidate(reason);
    }
  }

  async whenIdle(runnerId: string): Promise<void> {
    await this.transitions.get(runnerId);
  }

  private createHeartbeatTimer(runnerId: string, epoch: bigint): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      const session = this.active.get(runnerId);
      if (!session || session.epoch !== epoch) return;

      this.active.delete(runnerId);
      this.removeFromUserIndex(runnerId, session.userId);
      this.enqueue(runnerId, () =>
        this.options.onUnavailable?.(runnerId, epoch, 'heartbeat-expired', session.userId),
      );
      session.connection.invalidate('heartbeat-expired');
      observeRunnerGrpc({
        event: 'heartbeat-expired',
        streamClass: 'control',
        status: 'expired',
        runnerId,
        sessionEpoch: epoch,
        reconnectReason: 'heartbeat-expired',
      });
    }, this.options.heartbeatTimeoutMs);
    timer.unref();
    return timer;
  }

  private enqueue(runnerId: string, transition: () => void | Promise<void>): void {
    const previous = this.transitions.get(runnerId) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(transition)
      .catch((error) => this.options.onTransitionError?.(error, runnerId))
      .catch(() => undefined)
      .then(() => undefined);
    this.transitions.set(runnerId, next);
    void next.finally(() => {
      if (this.transitions.get(runnerId) === next) this.transitions.delete(runnerId);
    });
  }

  private addToUserIndex(runnerId: string, userId: string | null): void {
    if (!userId) return;
    const runners = this.runnersByUser.get(userId) ?? new Set<string>();
    runners.add(runnerId);
    this.runnersByUser.set(userId, runners);
  }

  private removeFromUserIndex(runnerId: string, userId: string | null): void {
    if (!userId) return;
    const runners = this.runnersByUser.get(userId);
    if (!runners) return;
    runners.delete(runnerId);
    if (runners.size === 0) this.runnersByUser.delete(userId);
  }
}
