import type {
  ClientDiagnostic,
  ClientPlatform,
  DesktopCapability,
  DiagnosticService,
} from '@funny/client-core';

import {
  browserEffectRuntime,
  createBrowserEffectService,
  type BrowserEffectRuntime,
} from './browser-effects';
import {
  browserLifecycleRuntime,
  browserNavigationRuntime,
  createBrowserLifecycleService,
  createBrowserNavigationService,
} from './browser-navigation';
import { browserStorageRuntime, createBrowserStorageService } from './browser-storage';
import { createBrowserTransportService, resolveWebEnvironment } from './browser-transport';

interface WindowWithDesktop extends Window {
  funnyDesktop?: DesktopCapability;
}

function readDesktopCapability(win: Window): DesktopCapability | undefined {
  // SAFETY: `funnyDesktop` is an optional preload-injected property not in DOM's Window interface;
  // it is only exposed by `packages/desktop/src/preload.ts` via `contextBridge.exposeInMainWorld`.
  const candidate = (win as WindowWithDesktop).funnyDesktop;
  if (candidate?.instanceId && candidate.settings && candidate.browser) {
    return candidate;
  }
  return undefined;
}

export interface CreateWebPlatformOptions {
  window: Window;
  document: Document;
  fetch: typeof fetch;
  serverPort?: string;
  allowedContainerOrigins?: string;
  showToast: BrowserEffectRuntime['toast'];
  reportDiagnostic?: (diagnostic: ClientDiagnostic) => void;
  requestLifetimeSignal?: () => AbortSignal;
}

export function createWebPlatform(options: CreateWebPlatformOptions): ClientPlatform {
  const diagnostics: DiagnosticService = {
    report:
      options.reportDiagnostic ?? ((diagnostic) => console.warn('[client-platform]', diagnostic)),
  };
  const desktop = readDesktopCapability(options.window);
  const environment = resolveWebEnvironment({
    isTauri: !desktop && '__TAURI_INTERNALS__' in options.window,
    pageOrigin: options.window.location.origin,
    serverPort: options.serverPort,
    allowedContainerOrigins: options.allowedContainerOrigins,
  });

  const platform: ClientPlatform = {
    diagnostics,
    storage: createBrowserStorageService(browserStorageRuntime(options.window), diagnostics),
    navigation: createBrowserNavigationService(browserNavigationRuntime(options.window)),
    lifecycle: createBrowserLifecycleService(
      browserLifecycleRuntime(options.window, options.document),
    ),
    transport: createBrowserTransportService(
      environment,
      options.fetch,
      diagnostics,
      options.requestLifetimeSignal,
    ),
    effects: createBrowserEffectService(
      browserEffectRuntime(options.window, options.showToast),
      diagnostics,
    ),
  };
  if (desktop) {
    platform.desktop = desktop;
  }
  return platform;
}
