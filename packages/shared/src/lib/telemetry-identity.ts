type TelemetrySource = 'funny-client' | 'funny-server' | 'funny-runtime';

/**
 * The Abbacchio channel an emitter writes to. An isolated instance
 * (`bun run dev:instance`) gets its own, `funny-client-<name>`: its benchmarks
 * and test runs in the main funny's channels read as the main funny being slow.
 */
export function telemetryChannel(source: TelemetrySource, instance: string | undefined): string {
  return instance ? `${source}-${instance}` : source;
}

/**
 * The value of `service.version`, what Abbacchio compares two builds by: the
 * short commit, with `-dirty` when the code had changes that are in no commit.
 */
export function telemetryVersion(build: { commit: string; dirty: boolean }): string {
  return build.dirty ? `${build.commit}-dirty` : build.commit;
}

function createIdentity(source: TelemetrySource, version: string) {
  const instanceId = crypto.randomUUID();
  return {
    source,
    instanceId,
    // Explicit headers also support transports predating the identity options.
    headers: { 'X-Source': source, 'X-Instance-Id': instanceId },
    resourceAttributes: { 'service.instance.id': instanceId, 'service.version': version },
  };
}

const identities = new Map<TelemetrySource, ReturnType<typeof createIdentity>>();

/**
 * One identity per emitter in this process/page, shared by all telemetry
 * clients. `readVersion` is asked once, when the identity is made.
 */
export function getTelemetryIdentity(source: TelemetrySource, readVersion: () => string) {
  let identity = identities.get(source);
  if (!identity) {
    identity = createIdentity(source, readVersion());
    identities.set(source, identity);
  }
  return identity;
}

/**
 * Test runs (bun test / vitest set NODE_ENV=test) inherit the developer's .env,
 * so without this guard their fixture errors land in the live Abbacchio channels
 * and ~/.funny/logs, indistinguishable from the running app's.
 */
export function isTestProcess(env: Record<string, string | undefined> = process.env): boolean {
  return env.NODE_ENV === 'test';
}

/** OTLP export is opt-in via OTLP_ENDPOINT and never active inside a test run. */
export function isTelemetryExportEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return !!env.OTLP_ENDPOINT && !isTestProcess(env);
}
