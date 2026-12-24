import { getTelemetryIdentity, telemetryVersion } from '@funny/shared/lib/telemetry-identity';

import { BUILD_INFO } from './build-info';

/**
 * The build this page loaded. The dev server names its checkout's commit in the
 * page (`devBuildVersion` in vite.config.ts), because `BUILD_INFO` is read once,
 * when Vite starts, and goes stale as soon as a commit lands under it.
 */
export function clientVersion(): string {
  const served = document.querySelector<HTMLMetaElement>('meta[name="funny-build"]')?.content;
  return served || telemetryVersion(BUILD_INFO);
}

/** The identity every telemetry emitter of this page sends. */
export function clientTelemetryIdentity() {
  return getTelemetryIdentity('funny-client', clientVersion);
}
