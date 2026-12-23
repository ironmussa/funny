/**
 * Origins the Content Security Policy allows besides the server's own.
 *
 * The policy is closed by default (`connect-src 'self'`, Security HI-9). Besides
 * the public avatar hosts (`@funny/shared/avatar-policy`), the one opening is the
 * client's telemetry export: the bundle is built with
 * `VITE_OTLP_ENDPOINT`, and when that endpoint is on another origin the policy
 * blocked every export, so a production build sent no client logs, metrics or
 * traces and nothing said so. A deployment that sets the same variable on the
 * server allows exactly that origin, and nothing else.
 */

/**
 * Where the client posts the form that creates the deployment's GitHub App: GitHub
 * takes an App's manifest only as a form post from the browser, so `form-action`
 * must name it. Only the origin: GitHub redirects the post (to its sign-in page).
 */
export const GITHUB_APP_FORM_ORIGIN = 'https://github.com';

/** The origin of `VITE_OTLP_ENDPOINT`, as a list for a policy directive; empty when unset or not http(s). */
export function clientTelemetryOrigins(env: Record<string, string | undefined>): string[] {
  const endpoint = env.VITE_OTLP_ENDPOINT?.trim() ?? '';
  if (!URL.canParse(endpoint)) return [];
  const url = new URL(endpoint);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return [];
  return [url.origin];
}
