const FALSE_FLAGS = new Set(['0', 'false', 'no', 'off']);

function normalizeFlag(value: string | undefined): string | undefined {
  const normalized = value?.trim().toLowerCase();
  return normalized ? normalized : undefined;
}

/**
 * Client telemetry follows the same rule as the runtime
 * (`packages/runtime/src/lib/telemetry-config.ts`): configuring an endpoint is
 * what enables export, in development as well as production. Previously the
 * browser stayed silent in development, so client metrics and logs — including
 * the always-on instrumentation listed in `packages/client/CLAUDE.md` — could
 * only ever be observed in production.
 *
 * `VITE_OTLP_ENABLED=false` remains the escape hatch to silence a noisy tab.
 *
 * A test run never exports, like the server and runtime (`isTelemetryExportEnabled`
 * in `@funny/shared`): `bun test` loads the developer's `.env` into
 * `import.meta.env`, so without this guard fixture logs land in the live
 * Abbacchio channels, indistinguishable from the running app's.
 */
export function isOtlpEnabled(
  endpoint: string | undefined,
  enabledFlag: string | undefined,
  testRun = false,
): boolean {
  if (testRun || !endpoint?.trim()) return false;

  const flag = normalizeFlag(enabledFlag);
  if (flag && FALSE_FLAGS.has(flag)) return false;

  return true;
}

const rawOtlpEndpoint: string | undefined = import.meta.env.VITE_OTLP_ENDPOINT;
const rawOtlpEnabled: string | undefined = import.meta.env.VITE_OTLP_ENABLED;

export const otlpEndpoint = rawOtlpEndpoint?.trim() || undefined;

// `bun test` exposes process.env (NODE_ENV=test) as import.meta.env; vitest sets MODE=test.
const isTestRun = import.meta.env.MODE === 'test' || import.meta.env.NODE_ENV === 'test';

export const otlpEnabled = isOtlpEnabled(otlpEndpoint, rawOtlpEnabled, isTestRun);
