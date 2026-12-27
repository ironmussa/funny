/** The server answered a frame request with something else than the frame. */
export class FrameFetchError extends Error {
  constructor(readonly status: number) {
    super(`frame-fetch-${status}`);
    this.name = 'FrameFetchError';
  }
}

/** First wait after the server refused a frame for its rate limit; doubled at each refusal in a row. */
const BACKOFF_MIN_MS = 1_000;
/**
 * The longest wait. The server's `Retry-After` is not used: it names its whole
 * window (a minute), while a sliding window lets requests in again long before.
 */
const BACKOFF_MAX_MS = 8_000;
/** Lost frames are reported at most this often, with how many were lost since. */
const REPORT_EVERY_MS = 30_000;

/**
 * Screencast frames arrive as references to fetch (one GET each). A playing
 * video repaints tens of times per second, and fetching every frame floods the
 * server with requests. Frames are latest-state, so per session at most one
 * fetch runs at a time and only the newest reference waits behind it: the
 * ones in between are skipped, never fetched.
 *
 * The server's rate limit covers every session, so a 429 makes them all wait,
 * longer at each refusal in a row. The newest frame is fetched after the wait,
 * the refused one when none came since: a page that stopped changing would
 * otherwise keep an old picture.
 */
export function createLatestFrameFetcher<T = string>(options: {
  fetch: (url: string) => Promise<T>;
  deliver: (sessionId: string, data: T) => void;
  /** `lost`: the frames that failed since the last report, this one included. */
  onError: (cause: unknown, lost: number) => void;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}) {
  const now = options.now ?? Date.now;
  const wait =
    options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const sessions = new Map<string, { pending: string | null }>();
  let backoffMs = 0;
  let resumeAt = 0;
  let lost = 0;
  let reportedAt = Number.NEGATIVE_INFINITY;

  const report = (cause: unknown): void => {
    lost += 1;
    if (now() - reportedAt < REPORT_EVERY_MS) return;
    reportedAt = now();
    options.onError(cause, lost);
    lost = 0;
  };

  const backOff = (): void => {
    // Sessions refused together count as one refusal.
    if (now() < resumeAt) return;
    backoffMs = Math.min(BACKOFF_MAX_MS, Math.max(BACKOFF_MIN_MS, backoffMs * 2));
    resumeAt = now() + backoffMs;
  };

  /** Fetch and deliver one frame; answers whether the server refused it for its rate limit. */
  const load = async (sessionId: string, url: string): Promise<boolean> => {
    try {
      const data = await options.fetch(url);
      if (now() >= resumeAt) backoffMs = 0;
      options.deliver(sessionId, data);
      return false;
    } catch (error) {
      report(error);
      if (!(error instanceof FrameFetchError) || error.status !== 429) return false;
      backOff();
      return true;
    }
  };

  const run = async (sessionId: string, state: { pending: string | null }): Promise<void> => {
    while (state.pending !== null) {
      const waitMs = resumeAt - now();
      if (waitMs > 0) {
        await wait(waitMs);
        continue;
      }
      const url = state.pending;
      state.pending = null;
      if (await load(sessionId, url)) state.pending ??= url;
    }
    sessions.delete(sessionId);
  };

  return {
    /** A frame reference arrived for a session. */
    push(sessionId: string, url: string): void {
      const state = sessions.get(sessionId);
      if (state) {
        state.pending = url; // replaces any older waiting frame
        return;
      }
      const started = { pending: url };
      sessions.set(sessionId, started);
      void run(sessionId, started);
    },
  };
}
