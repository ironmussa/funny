/**
 * Messages the owner's other threads sent to this thread and that wait for the
 * owner (openspec thread-to-thread-messages), as cards above the composer. The
 * owner sends one to the agent or discards it; a delivery that failed shows why
 * and can be sent again. Only the owner sees them: the caller renders this for
 * the thread's owner alone, and the server answers anyone else with 404.
 */
import type { ThreadMessage } from '@funny/shared/contracts/thread-messages';
import { Inbox } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  EventCard,
  EventCardActions,
  EventCardBar,
  EventCardBody,
  EventCardIcon,
} from '@/components/thread/EventCard';
import { FromThreadChip } from '@/components/thread/FromThreadChip';
import { Button } from '@/components/ui/button';
import { discardHeldThreadMessage, sendHeldThreadMessage } from '@/data/thread-messages/actions';
import { useHeldThreadMessages } from '@/data/thread-messages/hooks';
import { toastError } from '@/lib/toast-error';

function HeldMessageCard({ threadId, message }: { threadId: string; message: ThreadMessage }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<'send' | 'discard' | null>(null);
  const decide = (action: 'send' | 'discard') => {
    setBusy(action);
    const run = action === 'send' ? sendHeldThreadMessage : discardHeldThreadMessage;
    void run(threadId, message.id).match(
      () => setBusy(null),
      (error) => {
        setBusy(null);
        toastError(error);
      },
    );
  };
  return (
    <EventCard tone="warning" padding="none" data-testid={`held-thread-message-${message.id}`}>
      <EventCardBar>
        <EventCardIcon icon={Inbox} tone="warning" />
        <FromThreadChip
          threadId={message.fromThreadId}
          fallbackTitle={message.fromTitle}
          data-testid={`held-thread-message-from-${message.id}`}
        />
      </EventCardBar>
      <EventCardBody className="space-y-2">
        <p className="text-foreground line-clamp-6 whitespace-pre-wrap">{message.content}</p>
        {message.failure && (
          <p
            className="text-status-error"
            data-testid={`held-thread-message-failure-${message.id}`}
          >
            {message.failure}
          </p>
        )}
        <p className="text-muted-foreground">
          {t(
            'threadMessages.heldHint',
            'Another agent asks this thread to do something. It reaches the agent only if you send it.',
          )}
        </p>
        <EventCardActions>
          <Button
            size="xs"
            variant="ghost"
            disabled={busy !== null}
            onClick={() => decide('discard')}
            data-testid={`held-thread-message-discard-${message.id}`}
          >
            {t('threadMessages.discard', 'Discard')}
          </Button>
          <Button
            size="xs"
            disabled={busy !== null}
            onClick={() => decide('send')}
            data-testid={`held-thread-message-send-${message.id}`}
          >
            {message.failure
              ? t('threadMessages.sendAgain', 'Send again')
              : t('threadMessages.send', 'Send to the agent')}
          </Button>
        </EventCardActions>
      </EventCardBody>
    </EventCard>
  );
}

export function HeldThreadMessages({ threadId }: { threadId: string }) {
  const held = useHeldThreadMessages(threadId);
  if (!held?.length) return null;
  return (
    // The composer's own margins and width, so the cards line up with it.
    <div className="px-3 pb-2 sm:px-4" data-testid="held-thread-messages">
      <div className="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-2">
        {held.map((message) => (
          <HeldMessageCard key={message.id} threadId={threadId} message={message} />
        ))}
      </div>
    </div>
  );
}
