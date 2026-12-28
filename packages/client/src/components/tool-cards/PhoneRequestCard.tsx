/**
 * The card for a `device_connect_phone` call that found no free phone (openspec
 * `device-connect-phone`, D9): the agent asked the thread's owner to connect
 * one. The owner connects it here or declines; the agent is told either way.
 * Anyone else who sees the thread sees what was asked, with no way to answer.
 */
import type { PhoneRequestState, PhoneRequestView } from '@funny/shared/phone-connect';
import { TabletSmartphone } from 'lucide-react';
import { type ReactNode, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConnectPhoneDialog } from '@/components/device-panel/connect-phone/ConnectPhoneDialog';
import {
  EventCard,
  EventCardBadge,
  EventCardBar,
  EventCardBody,
} from '@/components/thread/EventCard';
import { Button } from '@/components/ui/button';
import { declinePhoneRequest } from '@/data/phone-requests/actions';
import { usePhoneRequest } from '@/data/phone-requests/hooks';
import { useThreadById } from '@/lib/thread-selectors';
import { toastError } from '@/lib/toast-error';
import { cn } from '@/lib/utils';
import { whilePending } from '@/lib/while-pending';
import { useAuthStore } from '@/stores/auth-store';
import { useThreadId } from '@/stores/thread-context';

/** `unknown`: it is being read, or cannot be. */
type CardState = PhoneRequestState | 'unknown';

function Frame({
  id,
  state,
  displayTime,
  children,
}: {
  id: string;
  state: CardState;
  displayTime?: string | null;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const settled = state !== 'pending' && state !== 'unknown';
  return (
    <EventCard padding="none" data-testid={`phone-request-card-${id}`} data-state={state}>
      <EventCardBar>
        <TabletSmartphone
          className={cn(
            'icon-sm shrink-0',
            state === 'pending' ? 'text-status-warning' : 'text-muted-foreground',
          )}
        />
        <span className="text-foreground shrink-0 font-medium">{t('phoneRequest.label')}</span>
        {displayTime && (
          <span className="text-muted-foreground shrink-0 tabular-nums">{displayTime}</span>
        )}
        {settled && (
          <span className="ml-auto flex shrink-0">
            <EventCardBadge done={state === 'connected'}>
              {t(`phoneRequest.badge.${state}`)}
            </EventCardBadge>
          </span>
        )}
      </EventCardBar>
      <EventCardBody className="space-y-2">{children}</EventCardBody>
    </EventCard>
  );
}

const Note = ({ children }: { children: ReactNode }) => (
  <p className="text-muted-foreground text-xs">{children}</p>
);

/** The owner's two answers. */
function Answer({ request }: { request: PhoneRequestView }) {
  const { t } = useTranslation();
  const [connecting, setConnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  // The runner gives the phone to the thread that waits; its event updates the card.
  const onConnected = useCallback(() => {}, []);
  const decline = async () => {
    const result = await whilePending(setBusy, () =>
      declinePhoneRequest(request.threadId, request.id),
    );
    if (result.isErr()) toastError(result.error, 'phoneRequest');
  };
  return (
    <div className="flex items-center justify-end gap-1">
      <Button
        size="xs"
        variant="ghost"
        disabled={busy}
        onClick={() => void decline()}
        data-testid={`phone-request-decline-${request.id}`}
      >
        {t('phoneRequest.decline')}
      </Button>
      <Button
        size="xs"
        disabled={busy}
        onClick={() => setConnecting(true)}
        data-testid={`phone-request-connect-${request.id}`}
      >
        {t('devicePanel.phone.connect')}
      </Button>
      <ConnectPhoneDialog
        open={connecting}
        onOpenChange={setConnecting}
        onConnected={onConnected}
        threadId={request.threadId}
      />
    </div>
  );
}

/** What happened to the request, or what it waits for. */
function Outcome({ request }: { request: PhoneRequestView }) {
  const { t } = useTranslation();
  const name = request.model?.replaceAll('_', ' ') || request.serial || '';
  return <Note>{t(`phoneRequest.outcome.${request.state}`, { name })}</Note>;
}

export function PhoneRequestCard({
  requestId,
  reason,
  displayTime,
}: {
  requestId: string;
  /** What the agent wrote in its call, for those who cannot read the request. */
  reason?: string;
  displayTime?: string | null;
}) {
  const { t } = useTranslation();
  const threadId = useThreadId() ?? undefined;
  const ownerId = useThreadById(threadId)?.userId;
  const viewerId = useAuthStore((s) => s.user?.id);
  // The request is on the owner's runner, which nobody else reaches.
  const isOther = !!ownerId && !!viewerId && ownerId !== viewerId;
  const { request, failed } = usePhoneRequest(threadId, isOther ? null : requestId);
  const shownReason = request?.reason ?? reason;

  return (
    <Frame id={requestId} state={request?.state ?? 'unknown'} displayTime={displayTime}>
      {shownReason && (
        <p
          className="text-foreground text-xs leading-relaxed break-words"
          data-testid={`phone-request-reason-${requestId}`}
        >
          {shownReason}
        </p>
      )}
      {request ? (
        <Outcome request={request} />
      ) : (
        <Note>
          {isOther
            ? t('phoneRequest.ownerOnly')
            : failed
              ? t('phoneRequest.unreadable')
              : t('phoneRequest.loading')}
        </Note>
      )}
      {request?.state === 'pending' && <Answer request={request} />}
    </Frame>
  );
}
