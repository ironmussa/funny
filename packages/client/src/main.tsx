import { AbbacchioProvider } from '@abbacchio/browser-transport/react';

import { THEME_CLASSES, THEMES } from './lib/theme';
import { clientComposition } from './platform/client-composition';
import { prefetchInitialThread } from './platform/prefetch-initial-thread';
import { startSessionDataPrefetch } from './platform/prefetch-session-data';
import { preloadThreadView } from './platform/thread-view-loader';

// Swallow benign "ResizeObserver loop completed with undelivered notifications"
// errors before any other listener (Abbacchio, React) sees them. They surface
// during Radix Collapsible/Sidebar layout transitions and have no user impact.
// Must run before AbbacchioProvider attaches its window error listener.
const RESIZE_OBSERVER_LOOP_RE =
  /^ResizeObserver loop (completed with undelivered notifications|limit exceeded)/;
window.addEventListener(
  'error',
  (e) => {
    if (e.message && RESIZE_OBSERVER_LOOP_RE.test(e.message)) {
      e.stopImmediatePropagation();
      e.preventDefault();
    }
  },
  true,
);
import { domAnimation, LazyMotion } from 'motion/react';
import { ThemeProvider, useTheme } from 'next-themes';
import React, { lazy, Suspense, useEffect, useState, useSyncExternalStore } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';

import { AppShellSkeleton } from './components/AppShellSkeleton';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoadingState } from './components/ui/loading-state';
import { TooltipProvider } from './components/ui/tooltip';
import { loadProfile } from './data/profile/queries';
import { resolveClientLogLevel } from './lib/client-logger';
import { keepHotUpdatesLocal } from './lib/console-capture';
import { bindDataLayerToSession } from './lib/data-layer-session';
import { takeGithubReturn } from './lib/github-return';
import './lib/thread-context-source';
import { otlpEnabled, otlpEndpoint } from './lib/otlp-config';
import { clientChannel, clientTelemetryIdentity } from './lib/telemetry-identity';
import { onAccountSwitched, onBeforeSignOut, useAuthStore } from './stores/auth-store';
import { useProjectStore } from './stores/project-store';
import { useSettingsStore } from './stores/settings-store';
import {
  finishUiStateSync,
  startUiStateSync,
  stopUiStateSync,
  uiStateReady,
} from './stores/ui-state-sync';
import '@fontsource/geist-sans/latin.css';
import '@fontsource/geist-mono/latin.css';
import '@fontsource/noto-sans/latin.css';
import '@fontsource/noto-sans-mono/latin.css';
import '@fontsource/jetbrains-mono/latin.css';

import './globals.css';
import './i18n/config';

// The platform is constructed and validated before React starts rendering.
// Factories migrated into client-core receive capabilities from this value.
void clientComposition;
bindDataLayerToSession();
const initialPathname = clientComposition.platform.navigation.current().pathname;
const hasInitialThread = prefetchInitialThread(initialPathname);

// The initial thread payload is normally ready in a few hundred milliseconds,
// so its view code—not the API—is the critical path. Start that chunk beside
// the data prefetch instead of waiting for the lazy App graph to evaluate.
if (hasInitialThread) void preloadThreadView();

// Why Did You Render adds substantial development-only startup work. Keep it
// available for focused diagnostics without charging every normal reload.
if (import.meta.env.DEV && import.meta.env.VITE_WDYR === 'true') {
  void import('./wdyr');
}

// Cache the desktop App import so AuthGate can overlap the module graph with
// its session request instead of starting it only after authentication.
let appModulePromise: Promise<{ default: typeof import('./App').App }> | undefined;
function preloadAppModule() {
  // The App graph reads the synced interface state when it loads.
  appModulePromise ??= uiStateReady()
    .then(() => import('./App'))
    .then((m) => ({ default: m.App }));
  return appModulePromise;
}
const App = lazy(preloadAppModule);
const MobilePage = lazy(() =>
  import('./components/MobilePage').then((m) => ({ default: m.MobilePage })),
);
const LoginPage = lazy(() =>
  import('./components/LoginPage').then((m) => ({ default: m.LoginPage })),
);
const AcceptInvitePage = lazy(() =>
  import('./components/AcceptInvitePage').then((m) => ({ default: m.AcceptInvitePage })),
);
const PublicFormPage = lazy(() =>
  import('./components/public-form/PublicFormPage').then((m) => ({ default: m.PublicFormPage })),
);
const GithubCallbackPage = lazy(() =>
  import('./components/github-connect/GithubCallbackPage').then((m) => ({
    default: m.GithubCallbackPage,
  })),
);
const SetupWizard = lazy(() =>
  import('./components/SetupWizard').then((m) => ({ default: m.SetupWizard })),
);

// Matches Tailwind's `md` breakpoint (768px)
const mobileQuery = window.matchMedia('(max-width: 767px)');
const subscribe = (cb: () => void) => {
  mobileQuery.addEventListener('change', cb);
  return () => mobileQuery.removeEventListener('change', cb);
};
const getSnapshot = () => mobileQuery.matches;

function ResponsiveShell() {
  const isMobile = useSyncExternalStore(subscribe, getSnapshot);
  return <Suspense fallback={<AppShellSkeleton />}>{isMobile ? <MobilePage /> : <App />}</Suspense>;
}

/** Extract invite token from URL path like /invite/<token> */
function getInviteToken(): string | null {
  const match = window.location.pathname.match(/^\/invite\/([^/]+)$/);
  return match ? match[1] : null;
}

/**
 * The token of a form link, `/f/<token>` (form-artifacts). Whoever opens one
 * has no account: the page is rendered instead of the app, with no session check.
 */
function getFormToken(): string | null {
  const match = window.location.pathname.match(/^\/f\/([A-Za-z0-9_-]+)\/?$/);
  return match ? match[1] : null;
}
const formToken = getFormToken();

/** Back from GitHub: taken out of the address bar before anything can record it. */
const githubReturn = takeGithubReturn();

// AuthGate is mounted everywhere but the preview window and form links. Its
// session request leaves first, before any lazy chunk, so it does not queue
// behind them on the browser's per-origin connections; the App graph follows
// at once instead of after AuthGate's first commit.
if (!formToken) {
  // The interface state that follows the user between browsers: applied before
  // the App module loads (`preloadAppModule`), saved before a sign-out clears
  // the storage.
  startUiStateSync({
    whenAuthenticated: (callback) => {
      const now = useAuthStore.getState();
      if (!now.isLoading && now.isAuthenticated) return callback();
      const unsubscribe = useAuthStore.subscribe((state) => {
        if (state.isLoading || !state.isAuthenticated) return;
        unsubscribe();
        callback();
      });
    },
  });
  onBeforeSignOut(finishUiStateSync);
  onAccountSwitched(stopUiStateSync);
  startSessionDataPrefetch();
  if (!mobileQuery.matches) void preloadAppModule();
}

function AuthGate() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const isLoading = useAuthStore((s) => s.isLoading);
  const initializeFromProfile = useSettingsStore((s) => s.initializeFromProfile);
  const { setTheme } = useTheme();
  const [inviteToken] = useState<string | null>(getInviteToken);
  const [setupCompleted, setSetupCompleted] = useState<boolean | null>(() => {
    // Use cached value so a backend restart doesn't flash the setup wizard
    return localStorage.getItem('funny:setupCompleted') === 'true' ? true : null;
  });

  // Start the project-name request as soon as auth and the cached setup gate
  // allow it. Waiting for the lazy App chunk to evaluate and commit delayed
  // this request by more than a second on a warm local reload (and much more
  // under CPU pressure). App reuses the same in-flight store promise.
  useEffect(() => {
    if (isLoading || !isAuthenticated || setupCompleted !== true) return;
    void useProjectStore.getState().loadProjects();
  }, [isAuthenticated, isLoading, setupCompleted]);

  // Fetch profile from server once authenticated (or in local mode)
  // This loads setup status, settings, and theme in a single request.
  // Retries on failure so a slow server start doesn't force the user
  // back through the setup wizard.
  const canCheckSetup = !isLoading && isAuthenticated;
  // The cleanup clears the retry timeout, and cancelled gates both pending promise continuations.
  // react-doctor-disable-next-line effect-needs-cleanup
  useEffect(() => {
    if (!canCheckSetup) return;

    let retries = 0;
    const maxRetries = 3;
    let retryTimeout: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;

    const fetchProfile = () => {
      loadProfile().then(
        (profile) => {
          if (cancelled) return;
          const completed = profile.setupCompleted ?? false;
          setSetupCompleted(completed);
          if (completed) {
            localStorage.setItem('funny:setupCompleted', 'true');
          } else {
            localStorage.removeItem('funny:setupCompleted');
          }
          initializeFromProfile(profile);
          if (profile.theme) {
            setTheme(profile.theme);
          }
        },
        () => {
          if (cancelled) return;
          if (retries < maxRetries) {
            // Server might still be starting — retry with backoff
            retries += 1;
            retryTimeout = setTimeout(fetchProfile, retries * 1000);
            return;
          }
          // The request layer does not auto-logout on initial profile 401.
          // Re-check Better Auth session; if the cookie never stuck, this clears
          // isAuthenticated and returns to login with a real cause.
          void useAuthStore
            .getState()
            .initialize()
            .then(() => {
              if (cancelled) return;
              if (!useAuthStore.getState().isAuthenticated) return;
              setSetupCompleted((current) => current ?? false);
            });
        },
      );
    };

    fetchProfile();

    return () => {
      cancelled = true;
      if (retryTimeout !== undefined) clearTimeout(retryTimeout);
    };
  }, [canCheckSetup, initializeFromProfile, setTheme]);

  if (isLoading) {
    return <AppShellSkeleton />;
  }

  // Invite link: show the accept/register page regardless of auth state.
  // The AcceptInvitePage handles both registration and login internally.
  if (inviteToken) {
    return (
      <Suspense fallback={<AppShellSkeleton />}>
        <AcceptInvitePage token={inviteToken} />
      </Suspense>
    );
  }

  // Not authenticated -> show login page
  if (!isAuthenticated) {
    return (
      <Suspense fallback={<AppShellSkeleton />}>
        <LoginPage />
      </Suspense>
    );
  }

  // Back from GitHub: finished in the session of whoever started the trip.
  if (githubReturn) {
    return (
      <Suspense fallback={<AppShellSkeleton />}>
        <GithubCallbackPage back={githubReturn} />
      </Suspense>
    );
  }

  // Wait for setup status to load
  if (setupCompleted === null) {
    return <AppShellSkeleton />;
  }

  // Setup not completed -> show setup wizard
  if (!setupCompleted) {
    return (
      <Suspense
        fallback={
          <div className="bg-background flex min-h-screen items-center justify-center">
            <LoadingState fill={false} label="Loading…" />
          </div>
        }
      >
        <SetupWizard onComplete={() => setSetupCompleted(true)} />
      </Suspense>
    );
  }

  // Local mode or authenticated multi -> show app
  return (
    <BrowserRouter>
      <ResponsiveShell />
    </BrowserRouter>
  );
}

/**
 * Around `AbbacchioProvider`: a parent's effect runs after its children's, so
 * the console is already captured when this one filters it.
 */
function ConsoleCaptureFilter({ children }: { children: React.ReactNode }) {
  useEffect(() => (import.meta.env.DEV ? keepHotUpdatesLocal() : undefined), []);
  return children;
}

// Reuse the existing root on HMR to prevent "createRoot on a container that
// has already been passed to createRoot" errors.
// Store the root on import.meta.hot.data so Vite HMR preserves it across module re-executions.
const rootEl = document.getElementById('root')!;
const savedRoot: ReactDOM.Root | undefined = import.meta.hot?.data?.reactRoot;
const root: ReactDOM.Root = savedRoot ?? ReactDOM.createRoot(rootEl);
if (import.meta.hot) {
  import.meta.hot.data.reactRoot = root;
}

root.render(
  <React.StrictMode>
    <ThemeProvider
      attribute="class"
      defaultTheme="one-dark"
      disableTransitionOnChange
      themes={[...THEMES]}
      value={THEME_CLASSES}
    >
      <ConsoleCaptureFilter>
        <AbbacchioProvider
          {...clientTelemetryIdentity()}
          endpoint={otlpEndpoint ?? ''}
          serviceName={clientChannel}
          captureConsole
          level={resolveClientLogLevel()}
          enabled={otlpEnabled}
          includeUrl={true}
          consoleOptions={{
            captureErrors: true,
            captureUnhandledRejections: true,
            captureStackTrace: true,
          }}
        >
          <TooltipProvider delayDuration={300} skipDelayDuration={0}>
            <ErrorBoundary area="app">
              <LazyMotion features={domAnimation} strict>
                {formToken ? (
                  <Suspense fallback={null}>
                    <PublicFormPage token={formToken} />
                  </Suspense>
                ) : (
                  <AuthGate />
                )}
              </LazyMotion>
            </ErrorBoundary>
          </TooltipProvider>
        </AbbacchioProvider>
      </ConsoleCaptureFilter>
    </ThemeProvider>
  </React.StrictMode>,
);

// React's development build never clears the render measures it records.
if (import.meta.env.DEV) {
  void import('./lib/dev-user-timings').then(({ keepUserTimingsBounded }) => {
    const stop = keepUserTimingsBounded();
    import.meta.hot?.dispose(stop);
  });
}

// Long frames (jerky scroll, late clicks) go to the same sink as the rest of the
// client telemetry, so they are reported wherever that sink exists.
if (import.meta.env.DEV || import.meta.env.VITE_OTLP_ENDPOINT) {
  void import('./lib/long-frame-telemetry').then(({ installLongFrameTelemetry }) => {
    const stop = installLongFrameTelemetry();
    import.meta.hot?.dispose(stop);
  });
}

// Keep the profiler off the initial bundle. Abbacchio owns the bounded sampler;
// Funny contributes only application-specific values. It ships in development
// and wherever OTLP is configured — a run is only useful if there is a sink to
// persist it into — and never starts sampling on its own.
//
// The condition reads `import.meta.env` directly instead of `otlpEnabled` so
// Vite folds it at build time: a production build without an OTLP endpoint drops
// the profiler entirely rather than shipping an unreachable chunk.
if (import.meta.env.DEV || import.meta.env.VITE_OTLP_ENDPOINT) {
  void Promise.all([
    import('@abbacchio/browser-transport'),
    import('./lib/browser-session-diagnostics'),
    import('./lib/memory-telemetry'),
    import('./lib/worker-diagnostics'),
  ]).then(
    ([
      { installMemoryProfiler },
      { getBrowserSessionDiagnostics },
      { publishMemorySample },
      { getWorkerDiagnostics },
    ]) => {
      const profiler = installMemoryProfiler({
        globalName: '__funnyMemory',
        filenamePrefix: 'funny-memory',
        domSelectors: {
          xterms: '.xterm',
          monacoEditors: '.monaco-editor',
          virtualRows: '[data-virtual-row-key]',
          messageItems: '[data-item-key]',
        },
        collectValues: () => ({
          browserPanel: getBrowserSessionDiagnostics(),
          workers: getWorkerDiagnostics(),
        }),
        onSample: publishMemorySample,
        readyMessage:
          '[funny:memory] Profiler ready. Start with __funnyMemory.start(); see openwiki/operations/client-memory-diagnostics.md',
        hot: import.meta.hot,
      });

      if (import.meta.env.VITE_MEMORY_PROFILER_AUTO_START === 'true') {
        void import('./lib/memory-profiler-auto-start').then(({ autoStartMemoryProfiler }) => {
          const status = autoStartMemoryProfiler(
            profiler,
            import.meta.env.VITE_MEMORY_PROFILER_AUTO_START,
          );
          if (status) {
            console.info(`[funny:memory] Automatic profile started: ${status.sessionId}`);
          }
        });
      }
    },
  );
}
