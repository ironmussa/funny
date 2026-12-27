/**
 * @domain subdomain: Runner ↔ Server Communication
 * @domain subdomain-type: supporting
 * @domain type: module
 * @domain layer: application
 *
 * Whether this runner process has reached its server yet.
 */

/** Resolved by the first active gRPC session of this process; a later one changes nothing. */
const firstSession = Promise.withResolvers<void>();

export function noteSessionActive(): void {
  firstSession.resolve();
}

/** Resolves once the server has been reached: at once after the first active session. */
export function whenFirstSessionActive(): Promise<void> {
  return firstSession.promise;
}
