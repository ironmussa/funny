/**
 * Whether the server this runner is connected to serves secret requests
 * (openspec agent-secret-requests). An older server refuses their data
 * operations; the runner learns it from the secret files it asks for at
 * every agent start, and from the tool itself, and lists
 * `funny_request_secret` only while the server serves it. Unknown until the
 * first answer: listed, so a fresh runner on a current server loses nothing.
 */

/** What an older server answers for an operation it does not know. */
export const OLD_SERVER_REFUSAL = 'operation is not allowed';

let supported: boolean | null = null;

/** Record what the server answered to a secret request operation. */
export function noteSecretRequestsSupport(answered: boolean): void {
  supported = answered;
}

/** Whether to list `funny_request_secret`: false only once the server refused one. */
export function secretRequestsSupported(): boolean {
  return supported !== false;
}

/** Tests: forget what the server answered. */
export function resetSecretRequestsSupport(): void {
  supported = null;
}
