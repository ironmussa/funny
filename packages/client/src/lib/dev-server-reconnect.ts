/**
 * Reloads a development page that lost the Vite dev server, once it answers.
 *
 * Without its connection the page gets no hot updates, and Vite then serves the
 * modules it had not loaded yet (a lazy view) with imports of newer copies of
 * the stores. The page ends up with two of each: the grid showed one thread
 * store while the realtime events went to the other, so an agent's answer only
 * appeared after a refresh.
 *
 * Vite means to reload the page itself, but its probe is a WebSocket with no
 * timeout: one that hangs, as when the computer sleeps, is awaited for ever.
 */

const RETRY_MS = 3_000;
const PROBE_TIMEOUT_MS = 5_000;

/** The part of `import.meta.hot` this needs. */
interface DisconnectSource {
  on: (event: 'vite:ws:disconnect', callback: () => void) => void;
  off: (event: 'vite:ws:disconnect', callback: () => void) => void;
}

interface ReconnectDeps {
  /** Whether the dev server answers. */
  probe: (signal: AbortSignal) => Promise<boolean>;
  reload: () => void;
  isVisible: () => boolean;
  retryMs: number;
  probeTimeoutMs: number;
}

/** Vite answers this header itself: it reaches neither the app nor the proxy. */
async function viteAnswers(signal: AbortSignal): Promise<boolean> {
  const response = await fetch('/', { headers: { Accept: 'text/x-vite-ping' }, signal });
  return response.status === 204;
}

/** A probe that hangs counts as no answer, even if it ignores its signal. */
function answersInTime({ probe, probeTimeoutMs }: ReconnectDeps): Promise<boolean> {
  const controller = new AbortController();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve(false);
      controller.abort();
    }, probeTimeoutMs);
    void probe(controller.signal)
      .catch(() => false)
      .then((answered) => {
        clearTimeout(timer);
        resolve(answered);
      });
  });
}

/** Watches the page's connection to Vite; the returned function stops it. */
export function reloadWhenDevServerReturns(
  hot: DisconnectSource,
  overrides: Partial<ReconnectDeps> = {},
): () => void {
  const deps: ReconnectDeps = {
    probe: viteAnswers,
    reload: () => window.location.reload(),
    isVisible: () => document.visibilityState === 'visible',
    retryMs: RETRY_MS,
    probeTimeoutMs: PROBE_TIMEOUT_MS,
    ...overrides,
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watching = false;
  let stopped = false;

  // The first try waits too: leaving the page also closes the connection.
  const scheduleTry = () => {
    timer = setTimeout(() => void tryReload(), deps.retryMs);
  };
  const tryReload = async () => {
    const answered = deps.isVisible() && (await answersInTime(deps));
    if (stopped) return;
    if (answered) deps.reload();
    else scheduleTry();
  };
  const onDisconnect = () => {
    if (watching) return;
    watching = true;
    scheduleTry();
  };

  hot.on('vite:ws:disconnect', onDisconnect);
  return () => {
    stopped = true;
    clearTimeout(timer);
    hot.off('vite:ws:disconnect', onDisconnect);
  };
}
