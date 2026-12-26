/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: value-object
 * @domain layer: domain
 *
 * A failed call to the factory's host, as its rules see it (openspec
 * factory-host-ports, D5): a closed set of kinds. A rule decides from the kind
 * alone whether to wait, look again later or fail; HTTP statuses, retries and
 * call budgets stay inside the adapter.
 */

export type HostCallErrorKind =
  /** The host's own call limit is used up; `resetAt` says when it comes back, if the host said. */
  | 'rate-limited'
  /** What was asked for does not exist on the host. */
  | 'not-found'
  /** The host refused this call (a rule, a permission of the credential it was made with). */
  | 'forbidden'
  /** The call conflicts with the state of what it acts on. */
  | 'conflict'
  /** The host failed or did not answer: the same call may work later. */
  | 'transient'
  /** The host rejected the call as it was made: repeating it does not help. */
  | 'invalid'
  /**
   * No credential for the repository: the host is not connected, its
   * integration is not installed there, or the factory's enabler has no
   * access. The host was not called, and every call would fail the same way.
   */
  | 'no-access';

export interface HostCallError {
  kind: HostCallErrorKind;
  message: string;
  /** What the host said in the body of a refusal, when it said something. */
  detail?: string;
  /** With `rate-limited`: when the limit resets (ISO time), if the host said. */
  resetAt?: string;
}

export type HostAccessErrorKind =
  | 'not-configured'
  | 'not-installed'
  | 'no-access'
  // The kind recorded in step results since before the ports existed: any
  // failure of the host that is not a missing credential.
  | 'github-error';

/**
 * A failed listing or pull request operation. Every error names its cause and
 * what to do about it; its kind is recorded in the step's result.
 */
export interface HostAccessError {
  kind: HostAccessErrorKind;
  message: string;
  /**
   * Why the host's call failed, when one was made or its credential was
   * refused by the port's token source: what a wait decides from (look again
   * later, or stop). Absent when the operation failed for another reason.
   */
  failure?: HostCallErrorKind;
  /** What the host said in the body of a refusal, when it said something. */
  detail?: string;
  /** With a `rate-limited` failure: when the limit resets (ISO time), if the host said. */
  resetAt?: string;
}
