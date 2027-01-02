import type { QueuedMessage } from '@funny/shared';
import { threadDisplayTitle } from '@funny/shared/thread-title';
import { Activity, Factory, MessagesSquare, Network, User, type LucideProps } from 'lucide-react';
import type { ComponentType } from 'react';
import { useTranslation } from 'react-i18next';

import { WatcherIcon } from '@/components/thread/activity-icons';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useThreadMessageSender } from '@/data/thread-messages/hooks';

/** Read only while the tooltip is open: the sending thread may not be loaded. */
function FromThread({ threadId }: { threadId: string }) {
  const { t } = useTranslation();
  const title = threadDisplayTitle(
    useThreadMessageSender(threadId)?.title,
    t('threadMessages.anotherThread', 'another thread'),
  );
  return t('threadMessages.fromThread', 'From thread {{title}}', { title });
}

const ORIGIN_ICONS: Record<
  NonNullable<QueuedMessage['origin']> | 'person',
  ComponentType<LucideProps>
> = {
  person: User,
  thread: MessagesSquare,
  factory: Factory,
  crew: Network,
  pulse: Activity,
  wake: WatcherIcon,
};

/** Who queued a message: a person, another thread, the factory or funny itself. */
export function QueueOrigin({ message }: { message: QueuedMessage }) {
  const { t } = useTranslation();
  const origin = message.origin ?? 'person';
  const Icon = ORIGIN_ICONS[origin];
  const labels = {
    person: t('prompt.queuedByPerson', 'Written by a person'),
    thread: t('prompt.queuedByThread', 'From another thread'),
    factory: t('threadMessages.fromFactory', 'From the factory'),
    crew: t('threadMessages.fromCrew', 'From funny, about its threads'),
    pulse: t('threadMessages.fromPulse', 'From Pulse, automatic event update'),
    wake: t('prompt.queuedByWake', 'Automatic: a watcher or a task that ended'),
  };
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={labels[origin]}
          data-testid={`queue-origin-${message.id}`}
          data-origin={origin}
          className="flex"
        >
          <Icon className="icon-xs" />
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {message.fromThreadId ? <FromThread threadId={message.fromThreadId} /> : labels[origin]}
      </TooltipContent>
    </Tooltip>
  );
}
