/**
 * Who sent a message another thread delivered (openspec thread-to-thread-messages):
 * the sending thread's title, linking to it. Shown instead of the owner, since
 * the owner did not write the message.
 */
import type { ServerMessageSource } from '@funny/shared/contracts/thread-messages';
import { threadDisplayTitle } from '@funny/shared/thread-title';
import { Activity, Factory, MessagesSquare, Network } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { useThreadMessageSender } from '@/data/thread-messages/hooks';
import { cn } from '@/lib/utils';
import { buildThreadPath } from '@/navigation/thread-paths';

export function FromThreadChip({
  threadId,
  fallbackTitle,
  'data-testid': testId,
}: {
  threadId: string;
  /** The title the server gave with the message, before the sender's row is read. */
  fallbackTitle?: string | null;
  'data-testid'?: string;
}) {
  const { t } = useTranslation();
  const sender = useThreadMessageSender(threadId);
  const title = threadDisplayTitle(
    sender?.title || fallbackTitle,
    t('threadMessages.anotherThread', 'another thread'),
  );
  const label = (
    <>
      <MessagesSquare className="icon-xs shrink-0" />
      <span className="truncate">
        {t('threadMessages.fromThread', 'From thread {{title}}', { title })}
      </span>
    </>
  );
  const className = 'text-muted-foreground text-compact inline-flex max-w-full items-center gap-1';
  return sender ? (
    <Link
      to={buildThreadPath(sender)}
      className={cn(className, 'hover:text-foreground hover:underline')}
      data-testid={testId ?? `from-thread-chip-${threadId}`}
    >
      {label}
    </Link>
  ) : (
    <span className={className} data-testid={testId ?? `from-thread-chip-${threadId}`}>
      {label}
    </span>
  );
}

/** Says a message is funny's own report, not the owner's: of the factory runs, crew, or Pulse. */
export function FromServerChip({ source }: { source: ServerMessageSource }) {
  const { t } = useTranslation();
  const { Icon, label } = {
    factory: { Icon: Factory, label: t('threadMessages.fromFactory', 'From the factory') },
    crew: { Icon: Network, label: t('threadMessages.fromCrew', 'From funny, about its threads') },
    pulse: { Icon: Activity, label: t('threadMessages.fromPulse', 'From Pulse') },
  }[source];
  return (
    <span
      className="text-muted-foreground text-compact inline-flex max-w-full items-center gap-1"
      data-testid={`message-from-${source}`}
    >
      <Icon className="icon-xs shrink-0" />
      <span className="truncate">{label}</span>
    </span>
  );
}
