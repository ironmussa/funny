/**
 * Which requests of a page are still in flight, from its CDP `Network` events,
 * so a caller can wait for the network to go quiet. It follows the page from
 * the moment the client attached: a request that started before the wait counts,
 * one that started before the client attached does not (CDP does not replay it).
 */

/** A stream the server keeps open: it never ends, so it never holds the page busy. */
const OPEN_ENDED_TYPE = 'EventSource';

export class NetworkActivity {
  /** Loader (document) of each request in flight, by request id. */
  private readonly inFlight = new Map<string, string>();
  private lastChange: number;

  constructor(private readonly now: () => number = Date.now) {
    this.lastChange = now();
  }

  started(requestId: string, loaderId: string, type?: string): void {
    if (type === OPEN_ENDED_TYPE) return;
    this.inFlight.set(requestId, loaderId);
    this.lastChange = this.now();
  }

  ended(requestId: string): void {
    if (this.inFlight.delete(requestId)) this.lastChange = this.now();
  }

  /** A new document: requests of the previous one may never report their end. */
  documentChanged(loaderId: string): void {
    for (const [id, loader] of this.inFlight) {
      if (loader !== loaderId) this.inFlight.delete(id);
    }
    this.lastChange = this.now();
  }

  /** Milliseconds without a request in flight; 0 while one is. */
  quietMs(): number {
    return this.inFlight.size > 0 ? 0 : this.now() - this.lastChange;
  }
}
