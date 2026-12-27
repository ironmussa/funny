import { ORIGIN_NOT_ALLOWED, SERVER_SHUTTING_DOWN } from '@funny/shared/socket-events';
import type { Socket } from 'socket.io-client';

import { toast } from '@/components/ui/toast';
import i18n from '@/i18n/config';
import { createClientLogger } from '@/lib/client-logger';
import { metric } from '@/lib/telemetry';

const log = createClientLogger('ws');
let notified = false;

/**
 * Act on a connection the server refused, which socket.io-client never retries
 * (it only retries network errors, and those are left to it). A server that is
 * shutting down is asked again, 2 s to 10 s apart, until it answers otherwise;
 * a page on an address that is not allowed is told so. Returns the teardown,
 * which cancels a pending retry.
 */
export function handleConnectRefusals(
  socket: Socket,
  delays: { firstMs: number; maxMs: number },
): () => void {
  let retry: ReturnType<typeof setTimeout> | null = null;
  let delayMs = delays.firstMs;

  const cancelRetry = () => {
    if (retry) clearTimeout(retry);
    retry = null;
  };
  const onConnect = () => {
    cancelRetry();
    delayMs = delays.firstMs;
  };
  const onRefused = (error: Error) => {
    if (error.message === ORIGIN_NOT_ALLOWED) notifyOriginNotAllowed();
    if (error.message !== SERVER_SHUTTING_DOWN || retry) return;
    metric('ws.connect_refused', 1, {
      unit: '1',
      type: 'sum',
      attributes: { reason: 'shutting-down' },
    });
    retry = setTimeout(() => {
      retry = null;
      if (!socket.active) socket.connect();
    }, delayMs);
    delayMs = Math.min(delayMs * 2, delays.maxMs);
  };

  socket.on('connect', onConnect);
  socket.on('connect_error', onRefused);
  return () => {
    cancelRetry();
    socket.off('connect', onConnect);
    socket.off('connect_error', onRefused);
  };
}

/** Asking again changes nothing until someone changes the address: say it once. */
function notifyOriginNotAllowed(): void {
  const { origin } = location;
  log.warn('Live updates are off: the server does not allow this address', { origin });
  metric('ws.connect_refused', 1, { unit: '1', type: 'sum', attributes: { reason: 'origin' } });
  if (notified) return;
  notified = true;
  toast.warning(i18n.t('errors.originNotAllowed.title'), {
    id: 'realtime-origin-not-allowed',
    description: i18n.t('errors.originNotAllowed.description', { origin }),
    duration: Infinity,
  });
}
