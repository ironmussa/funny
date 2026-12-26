import { create, type JsonObject } from '@bufbuild/protobuf';
import type { ClientRealtimePort } from '@funny/client-core';
import {
  DeliveryClass,
  DeliveryMetadataSchema,
  RequestMetadataSchema,
} from '@funny/shared/browser-v1/common';
import { InteractiveEnvelopeSchema } from '@funny/shared/browser-v1/interactive';

import { createInputOrdinals } from './input-ordinals';

interface BrowserSessionTransport extends Pick<ClientRealtimePort, 'sendInteractive'> {
  connected(): boolean;
}

// Kept across Vite HMR: an edit re-evaluates this module, but the socket that
// installed the transport lives on in use-ws.ts, which does not install it again.
// Without this every browser panel failed with "Browser connection unavailable"
// until the page was reloaded.
// SAFETY: `browserSessionTransport` is written only by installBrowserSessionTransport below.
let transport: BrowserSessionTransport | null =
  (import.meta.hot?.data?.browserSessionTransport as BrowserSessionTransport | null | undefined) ??
  null;
const browserInputOrdinals = createInputOrdinals();
const browserHeartbeatOrdinals = new Map<string, bigint>();

/**
 * The connection owner installs the transport when it connects, and calls the
 * returned function when it closes. That removes this transport only: after a hot
 * update the new copy of use-ws.ts connects before the old one closes, and the
 * old one must not take the new one's transport away.
 */
export function installBrowserSessionTransport(installed: BrowserSessionTransport): () => void {
  const hotData = import.meta.hot?.data;
  transport = installed;
  if (hotData) hotData.browserSessionTransport = installed;
  return () => {
    if (transport === installed) transport = null;
    if (hotData?.browserSessionTransport === installed) hotData.browserSessionTransport = null;
  };
}

type BrowserSessionRealtimeCommand =
  | { case: 'open'; targetUrl: string; projectId?: string }
  | { case: 'navigate'; targetUrl: string }
  | { case: 'input'; action: JsonObject }
  | { case: 'inspect'; selector: JsonObject; requestId: string }
  | { case: 'execute'; expression: string; requestId: string }
  | { case: 'historyNavigation'; action: string; requestId: string }
  | { case: 'screenshot'; requestId: string }
  | { case: 'heartbeat' }
  | { case: 'close'; reason?: string; closeId?: string };

/** Send browser-session commands through their independently negotiated traffic class. */
export function sendBrowserSessionRealtime(
  browserSessionId: string,
  command: BrowserSessionRealtimeCommand,
): boolean {
  if (!transport || !transport.connected()) return false;
  let deliveryClass: DeliveryClass;
  let payload: any;
  let requestId: string | undefined;
  switch (command.case) {
    case 'open':
      deliveryClass = DeliveryClass.SNAPSHOT_RECOVERABLE;
      payload = {
        case: 'open',
        value: { targetUrl: command.targetUrl, projectId: command.projectId },
      };
      break;
    case 'navigate':
      deliveryClass = DeliveryClass.COALESCIBLE;
      payload = { case: 'navigate', value: { targetUrl: command.targetUrl } };
      break;
    case 'input': {
      deliveryClass = DeliveryClass.AT_MOST_ONCE;
      const ordinal = browserInputOrdinals.next(browserSessionId);
      payload = { case: 'input', value: { inputOrdinal: ordinal, action: command.action } };
      break;
    }
    case 'inspect':
      deliveryClass = DeliveryClass.SNAPSHOT_RECOVERABLE;
      requestId = command.requestId;
      payload = { case: 'inspect', value: { selector: command.selector } };
      break;
    case 'execute':
      deliveryClass = DeliveryClass.AT_MOST_ONCE;
      requestId = command.requestId;
      payload = { case: 'execute', value: { expression: command.expression } };
      break;
    case 'historyNavigation':
      deliveryClass = DeliveryClass.AT_MOST_ONCE;
      requestId = command.requestId;
      payload = { case: 'historyNavigation', value: { action: command.action } };
      break;
    case 'screenshot':
      deliveryClass = DeliveryClass.AT_MOST_ONCE;
      requestId = command.requestId;
      payload = { case: 'screenshot', value: {} };
      break;
    case 'heartbeat': {
      deliveryClass = DeliveryClass.VOLATILE;
      const ordinal = (browserHeartbeatOrdinals.get(browserSessionId) ?? 0n) + 1n;
      browserHeartbeatOrdinals.set(browserSessionId, ordinal);
      payload = { case: 'heartbeat', value: { ordinal } };
      break;
    }
    case 'close':
      deliveryClass = DeliveryClass.SNAPSHOT_RECOVERABLE;
      payload = {
        case: 'close',
        value: {
          reason: command.reason ?? 'user',
          closeId: command.closeId || undefined,
        },
      };
      break;
  }
  transport.sendInteractive(
    create(InteractiveEnvelopeSchema, {
      metadata: requestId ? create(RequestMetadataSchema, { requestId }) : undefined,
      delivery: create(DeliveryMetadataSchema, { deliveryClass }),
      payload: { case: 'browserSession', value: { browserSessionId, payload } },
    }),
  );
  return true;
}
