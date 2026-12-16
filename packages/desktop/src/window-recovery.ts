/**
 * Keep the main window on funny. Two things could leave it blank for good:
 *
 * - its page went away (a reload, a navigation, a renderer crash) while an
 *   embedded browser tab was shown: the tab is a native view above the page,
 *   and only the page that placed it hides it again, so a failed tab's white
 *   page covered the whole window;
 * - a main-frame load failed, or the renderer died, and nothing loaded funny
 *   again.
 *
 * So every main-frame navigation parks the embedded tabs (the panel shows its
 * tab again once the page is back), a renderer crash or a failed load of
 * another origin loads funny's origin again (a few times a minute at most),
 * and each of those is logged, so the next blank window says what led to it.
 */

const FAILED_LOAD_ABORTED = -3; // ERR_ABORTED: a newer navigation replaced it

/** What to load after a failed navigation: the same page on funny's origin, or its root. */
export function recoveryUrlFor(failedUrl: string, allowedOrigin: string): string {
  try {
    const failed = new URL(failedUrl);
    const allowed = new URL(allowedOrigin);
    if (failed.hostname === allowed.hostname) {
      return `${allowed.origin}${failed.pathname}${failed.search}${failed.hash}`;
    }
    return allowed.origin;
  } catch {
    return allowedOrigin;
  }
}

/** Whether a failed main-frame load should bring funny back (another origin, not a replaced load). */
export function shouldRecoverFailedLoad(
  errorCode: number,
  failedUrl: string,
  allowedOrigin: string,
): boolean {
  if (errorCode === FAILED_LOAD_ABORTED) return false;
  try {
    return new URL(failedUrl).origin !== new URL(allowedOrigin).origin;
  } catch {
    return true;
  }
}

/** At most `max` recoveries within `windowMs`, so a broken origin cannot loop. */
export class RecoveryBudget {
  private readonly times: number[] = [];

  constructor(
    private readonly max = 3,
    private readonly windowMs = 60_000,
  ) {}

  take(now: number): boolean {
    while (this.times.length > 0 && now - this.times[0]! > this.windowMs) this.times.shift();
    if (this.times.length >= this.max) return false;
    this.times.push(now);
    return true;
  }
}

export interface MainWindowRecoveryDeps {
  getAllowedOrigin: () => string;
  /** The URL the main window shows now. */
  currentUrl: () => string;
  /** Load `url` in the main window (nothing when the window is gone). */
  load: (url: string) => Promise<void>;
  /** Park every embedded browser tab: the page that showed them is going away. */
  parkEmbeddedTabs: () => void;
  log: (message: string) => void;
  now?: () => number;
  budget?: RecoveryBudget;
}

/** What the main window's events do (`main.ts` connects them to its `webContents`). */
export class MainWindowRecovery {
  private readonly budget: RecoveryBudget;
  private readonly now: () => number;

  constructor(private readonly deps: MainWindowRecoveryDeps) {
    this.budget = deps.budget ?? new RecoveryBudget();
    this.now = deps.now ?? Date.now;
  }

  /** `did-start-navigation`. */
  navigationStarted(url: string, isMainFrame: boolean, isSameDocument: boolean): void {
    if (!isMainFrame || isSameDocument) return;
    this.deps.parkEmbeddedTabs();
    this.deps.log(`main window: navigating to ${url}`);
  }

  /** `did-fail-load`. */
  loadFailed(errorCode: number, description: string, url: string, isMainFrame: boolean): void {
    if (!isMainFrame) return;
    this.deps.log(`main window: failed to load ${url} (${errorCode} ${description})`);
    const allowed = this.deps.getAllowedOrigin();
    if (!shouldRecoverFailedLoad(errorCode, url, allowed)) return;
    this.recover(recoveryUrlFor(url, allowed), `left funny's origin (${allowed})`);
  }

  /** `render-process-gone`. */
  rendererGone(reason: string, exitCode: number): void {
    this.deps.parkEmbeddedTabs();
    this.recover(
      recoveryUrlFor(this.deps.currentUrl(), this.deps.getAllowedOrigin()),
      `renderer gone (${reason}, exit ${exitCode})`,
    );
  }

  private recover(url: string, why: string): void {
    if (!this.budget.take(this.now())) {
      this.deps.log(`main window: ${why}; not reloading again (too many recoveries in a minute)`);
      return;
    }
    this.deps.log(`main window: ${why}; loading ${url}`);
    void this.deps.load(url).catch((error: Error) => {
      this.deps.log(`main window: reload failed: ${error.message}`);
    });
  }
}
