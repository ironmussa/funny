/**
 * Telling the server the runner's provider state outside a connection.
 *
 * The server learns which providers a runner can run when the runner connects.
 * A provider installed or toggled while the runner runs would then stay unknown
 * to the model picker until a restart, so the routes that change it call
 * `advertiseProviderState` here. The team client, which owns the connection,
 * supplies the sender (`configureProviderAdvertisement`); routes do not import it.
 */

import { log } from '../lib/logger.js';

/** Sends the current provider state; false when the server did not accept it. */
type ProviderAdvertiser = () => Promise<boolean>;

let advertiser: ProviderAdvertiser | null = null;

export function configureProviderAdvertisement(send: ProviderAdvertiser | null): void {
  advertiser = send;
}

/**
 * Best effort, and never rejects: a runner with no server connection has
 * nothing to tell, and a refused advertisement is repeated at the next connection.
 */
export async function advertiseProviderState(): Promise<void> {
  if (!advertiser) return;
  const accepted = await advertiser().catch(() => false);
  if (!accepted) {
    log.warn('Provider state was not advertised to the server', { namespace: 'runner' });
  }
}
