import { createHash, randomUUID } from 'node:crypto';

interface BrowserV1Resource {
  id: string;
  userId: string;
  bytes: Uint8Array;
  mediaType: string;
  entityTag: string;
  expiresAt: Date;
}

/**
 * Short-lived binary resources (browser and desktop frames) a browser fetches
 * by id right after it is told about them. Bounded three ways: per resource,
 * per user and in total; expired ones are swept by a timer, so a stream that
 * stops does not leave its last frames in memory until the next `put`.
 */
/** Bytes and resources a store holds (tests, diagnostics). */
export interface BrowserV1ResourceUsage {
  total: number;
  user: number;
  count: number;
}

export class BrowserV1ResourceStore {
  private readonly resources = new Map<string, BrowserV1Resource>();
  private readonly bytesByUser = new Map<string, number>();
  private totalBytes = 0;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly options: {
      maxResourceBytes: number;
      maxTotalBytes: number;
      /** What one user's resources may hold together; defaults to `maxTotalBytes`. */
      maxUserBytes?: number;
      retentionMs: number;
      /** How often expired resources are swept; defaults to `retentionMs`. */
      sweepIntervalMs?: number;
      now?: () => number;
      id?: () => string;
    },
  ) {}

  put(userId: string, bytes: Uint8Array, mediaType: string): BrowserV1Resource | null {
    this.prune();
    if (bytes.byteLength > this.options.maxResourceBytes) return null;
    const maxUserBytes = this.options.maxUserBytes ?? this.options.maxTotalBytes;
    if (bytes.byteLength > maxUserBytes) return null;
    // A user over their budget loses their own oldest resources, never another user's.
    while (this.userBytes(userId) + bytes.byteLength > maxUserBytes) {
      const oldestId = this.oldestOf(userId);
      if (!oldestId) return null;
      this.remove(oldestId);
    }
    while (this.totalBytes + bytes.byteLength > this.options.maxTotalBytes) {
      const oldestId: string | undefined = this.resources.keys().next().value;
      if (!oldestId) return null;
      this.remove(oldestId);
    }
    const id = this.options.id?.() ?? randomUUID();
    const resource: BrowserV1Resource = {
      id,
      userId,
      bytes,
      mediaType,
      entityTag: `"${createHash('sha256').update(bytes).digest('hex')}"`,
      expiresAt: new Date(this.now() + this.options.retentionMs),
    };
    this.resources.set(id, resource);
    this.totalBytes += bytes.byteLength;
    this.bytesByUser.set(userId, this.userBytes(userId) + bytes.byteLength);
    this.startSweep();
    return resource;
  }

  get(id: string, userId: string): BrowserV1Resource | undefined {
    this.prune();
    const resource = this.resources.get(id);
    return resource?.userId === userId ? resource : undefined;
  }

  /** Bytes held now, in total and for `userId`. */
  usage(userId?: string): BrowserV1ResourceUsage {
    return {
      total: this.totalBytes,
      user: userId ? this.userBytes(userId) : 0,
      count: this.resources.size,
    };
  }

  /** Drop expired resources; stops the sweep timer once nothing is held. */
  sweep(): void {
    this.prune();
    if (this.resources.size === 0) this.stopSweep();
  }

  /** Drop every resource and stop the sweep timer (shutdown, tests). */
  dispose(): void {
    this.stopSweep();
    this.resources.clear();
    this.bytesByUser.clear();
    this.totalBytes = 0;
  }

  private startSweep(): void {
    if (this.sweepTimer) return;
    const interval = this.options.sweepIntervalMs ?? this.options.retentionMs;
    this.sweepTimer = setInterval(() => this.sweep(), interval);
    // The sweep never keeps the process alive.
    this.sweepTimer.unref?.();
  }

  private stopSweep(): void {
    if (!this.sweepTimer) return;
    clearInterval(this.sweepTimer);
    this.sweepTimer = null;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private userBytes(userId: string): number {
    return this.bytesByUser.get(userId) ?? 0;
  }

  private oldestOf(userId: string): string | undefined {
    for (const [id, resource] of this.resources) {
      if (resource.userId === userId) return id;
    }
    return undefined;
  }

  private prune(): void {
    const now = this.now();
    for (const [id, resource] of this.resources) {
      if (resource.expiresAt.getTime() <= now) this.remove(id);
    }
  }

  private remove(id: string): void {
    const resource = this.resources.get(id);
    if (!resource) return;
    this.totalBytes -= resource.bytes.byteLength;
    const left = this.userBytes(resource.userId) - resource.bytes.byteLength;
    if (left > 0) this.bytesByUser.set(resource.userId, left);
    else this.bytesByUser.delete(resource.userId);
    this.resources.delete(id);
  }
}

/**
 * Frames are fetched right after their reference is sent (the browser keeps
 * only the newest one waiting), so 10 s is ample; one user's streams hold at
 * most 16 MiB of the 64 MiB.
 */
export const browserV1ResourceStore = new BrowserV1ResourceStore({
  maxResourceBytes: 8 * 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024,
  maxUserBytes: 16 * 1024 * 1024,
  retentionMs: 10_000,
});
