/**
 * Child-process environment scrubbing (security M8).
 *
 * Agents, PTY shells and user commands run code the runner does not control (a
 * prompt-injected agent can simply `env`). They must never inherit the
 * runner's / server's own credentials. Every child-env builder goes through
 * {@link buildChildEnv} (or {@link scrubSensitiveEnv}) instead of an ad-hoc
 * `{ ...process.env }`.
 *
 * Only funny's OWN infrastructure secrets are removed, and the location of its
 * data directory (what a child does with it lands on the live runner's files). User-facing provider
 * credentials (ANTHROPIC_API_KEY, OPENAI_API_KEY, GH_TOKEN, …) are left alone:
 * agents legitimately need them.
 */

/** funny's infrastructure secrets and its data directory. Never passed to a child. */
export const SENSITIVE_ENV_VARS: readonly string[] = [
  // Runner ↔ server
  'RUNNER_AUTH_SECRET',
  'RUNNER_INVITE_TOKEN',
  'RUNNER_PROVISION_TOKEN',
  // thread-sandboxes: injected explicitly into Claude agents only (agent-env.ts).
  'FUNNY_LLM_PROXY_TOKEN',
  'RUNNER_TOKEN',
  'FUNNY_RUNNER_TOKEN',
  'FUNNY_RUNNER_FORWARDING_KEY',
  // Server-side shared secrets
  'SCHEDULER_AUTH_SECRET',
  'INGEST_WEBHOOK_SECRET',
  'REVIEW_WEBHOOK_SECRET',
  'BETTER_AUTH_SECRET',
  'AGENT_HTTP_AUTH_TOKEN',
  'FUNNY_AGENT_HTTP_AUTH_TOKEN',
  'WEB_PUSH_PRIVATE_KEY',
  'SMTP_PASS',
  'ADMIN_PASSWORD',
  // Database
  'DATABASE_URL',
  'DB_PASSWORD',
  'PGPASSWORD',
  // Deployment tooling
  'RAILWAY_TOKEN',
  'RAILWAY_API_TOKEN',
  // Desktop embedded browser relay (token-bearing loopback endpoint)
  'FUNNY_DESKTOP_RELAY',
  'FUNNY_DESKTOP_INSTANCE',
  // Not a secret: funny's own data directory. A funny, or its tests, started by an
  // agent would work on the files of the runner the agent runs on.
  'FUNNY_DATA_DIR',
];

/**
 * Where funny's own server, runner and client listen (openspec `agent-ports`).
 * Not secrets: most development servers read `PORT`, so a project started by an
 * agent would try the port of the funny it runs on. The ports of a worktree are
 * delivered on purpose (`worktreePortEnv`, `@funny/core/ports`).
 */
const FUNNY_PORT_ENV_VARS: ReadonlySet<string> = new Set([
  'PORT',
  'HOST',
  'CLIENT_PORT',
  'VITE_PORT',
  'VITE_SERVER_PORT',
  'RUNNER_PORT',
  'RUNNER_HOST',
  'RUNNER_GRPC_PORT',
  'RUNNER_GRPC_HOST',
  'RUNNER_GRPC_ENDPOINT',
  'CORS_ORIGIN',
]);

const SENSITIVE = new Set(SENSITIVE_ENV_VARS);

/** True when `name` is a funny variable that children must not see. */
export function isSensitiveEnvVar(name: string): boolean {
  return SENSITIVE.has(name.toUpperCase());
}

/**
 * True when a child must not inherit this variable of funny's own process: its
 * secrets, its ports, and the `NODE_ENV=production` of a deployed runner. That one describes
 * funny, not the project a command works on: with it, installs leave out the
 * development dependencies and React loads its production build in tests. Other
 * values stay (`test` tells funny's own processes they run under a test).
 */
export function isFunnyOwnEnv(name: string, value: string | undefined): boolean {
  return (
    isSensitiveEnvVar(name) ||
    FUNNY_PORT_ENV_VARS.has(name.toUpperCase()) ||
    (name === 'NODE_ENV' && value === 'production')
  );
}

/** Return a copy of `env` without what belongs to funny's own process ({@link isFunnyOwnEnv}). */
export function scrubSensitiveEnv<T extends Record<string, string | undefined>>(env: T): T {
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (!isFunnyOwnEnv(key, value)) out[key] = value;
  }
  // SAFETY: `out` holds env's own entries minus funny's own; callers pass
  // process-environment maps whose declared keys are not secrets, so the shape of T holds.
  return out as T;
}

/**
 * Build a child env: the parent environment (default `process.env`) with
 * secrets stripped, then `extra` merged on top. `extra` is caller-controlled
 * and is NOT scrubbed, but the parent's secrets never leak through.
 */
export function buildChildEnv(
  extra?: Record<string, string | undefined>,
  base: Record<string, string | undefined> = process.env,
): NodeJS.ProcessEnv {
  return { ...scrubSensitiveEnv(base), ...extra };
}
