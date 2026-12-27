/**
 * @domain subdomain: Shared Kernel
 * @domain type: value-object
 * @domain layer: domain
 */

/**
 * The server did not answer one of the runner's data operations in time: no
 * answer arrived, the connection did not come back, or the server gave up at
 * its own deadline. `handleError` answers it with a 504.
 */
export class DataRequestTimeoutError extends Error {
  constructor(
    /** The data operation, e.g. `data:get_thread`. */
    readonly operation: string,
    message: string,
  ) {
    super(message);
    this.name = 'DataRequestTimeoutError';
  }
}
