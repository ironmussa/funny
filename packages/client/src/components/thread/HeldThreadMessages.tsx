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
    <div
      className="border-status-warning/40 bg-status-warning/5 rounded-md border px-3 py-2 text-sm"
      data-testid={`held-thread-message-${message.id}`}
    >
      <div className="mb-1 flex items-center gap-2">
        <Inbox className="text-status-warning icon-sm shrink-0" />
        <FromThreadChip
          threadId={message.fromThreadId}
          fallbackTitle={message.fromTitle}
          data-testid={`held-thread-message-from-${message.id}`}
        />
      </div>
      <p className="text-foreground line-clamp-6 whitespace-pre-wrap">{message.content}</p>
      {message.failure && (
        <p
          className="text-status-error text-compact mt-1"
          data-testid={`held-thread-message-failure-${message.id}`}
        >
          {message.failure}
        </p>
      )}
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-muted-foreground text-compact">
          {t(
            'threadMessages.heldHint',
            'Another agent asks this thread to do something. It reaches the agent only if you send it.',
          )}
        </span>
        <div className="flex shrink-0 gap-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={busy !== null}
            onClick={() => decide('discard')}
            data-testid={`held-thread-message-discard-${message.id}`}
          >
            {t('threadMessages.discard', 'Discard')}
          </Button>
          <Button
            size="sm"
            disabled={busy !== null}
            onClick={() => decide('send')}
            data-testid={`held-thread-message-send-${message.id}`}
          >
            {message.failure
              ? t('threadMessages.sendAgain', 'Send again')
              : t('threadMessages.send', 'Send to the agent')}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function HeldThreadMessages({ threadId }: { threadId: string }) {
  const held = useHeldThreadMessages(threadId);
  if (!held?.length) return null;
  return (
    <div className="flex flex-col gap-2 px-4 pb-2" data-testid="held-thread-messages">
      {held.map((message) => (
        <HeldMessageCard key={message.id} threadId={threadId} message={message} />
      ))}
    </div>
  );
}
