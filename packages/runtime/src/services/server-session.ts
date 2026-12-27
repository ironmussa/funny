/**
 * @domain subdomain: Runner ↔ Server Communication
 * @domain subdomain-type: supporting
 * @domain type: module
 * @domain layer: application
 *
 * Whether this runner process has a session with its server now, and whether
 * it ever had one. `team-client.ts` is the only writer.
 */

/** Resolved by the first active gRPC session of this process; a later one changes nothing. */
const firstSession = Promise.withResolvers<void>();
const activeListeners = new Set<() => void>();
let active = false;

/** A session is active: the first one, or a reconnection. */
export function noteSessionActive(): void {
  active = true;
  firstSession.resolve();
  for (const listener of activeListeners) listener();
}

/** The session was lost, replaced or shut down. */
export function noteSessionEnded(): void {
  active = false;
}

export function isServerSessionActive(): boolean {
  return active;
}

/** Calls `listener` at each session that becomes active from now on; returns the unsubscribe. */
export function onServerSessionActive(listener: () => void): () => void {
  activeListeners.add(listener);
  return () => activeListeners.delete(listener);
}

/** Resolves once the server has been reached: at once after the first active session. */
export function whenFirstSessionActive(): Promise<void> {
  return firstSession.promise;
}

/** The server was not reached, or did not answer, in time. */
export class ServerTimeoutError extends Error {}
