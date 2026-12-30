import { autoScrollForElements } from '@atlaskit/pragmatic-drag-and-drop-auto-scroll/element';
import type { QueuedMessage } from '@funny/shared';
import { ListOrdered, Pause, Play, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Spinner } from '@/components/ui/spinner';
import { useImageLightbox } from '@/hooks/use-image-lightbox';
import type { QueueControls } from '@/hooks/use-prompt-queue';
import { queuedLightboxImages } from '@/lib/image-attachment-url';
import { idsAfterMove } from '@/lib/queued-preview';

import { QueueIconButton } from './QueueIconButton';
import { QueueItem } from './QueueItem';
import { useQueueEditing } from './use-queue-editing';

interface PromptQueueProps {
  queuedCount: number;
  queuedMessages: QueuedMessage[];
  queueLoading: boolean;
  /** The owner paused the queue: its messages wait until it is resumed. */
  queuePaused?: boolean;
  /** Absent where the queue cannot be changed. */
  controls?: QueueControls;
}

/** How many messages wait, whether the queue is paused, and what acts on all of it. */
function QueueHeader({
  count,
  paused,
  controls,
}: {
  count: number;
  paused: boolean;
  controls: QueueControls | undefined;
}) {
  const { t } = useTranslation();
  const [confirmClear, setConfirmClear] = useState(false);
  return (
    <div className="flex h-7 items-center gap-1.5">
      <ListOrdered className="icon-xs text-muted-foreground shrink-0" />
      <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">
        {count === 1
          ? t('prompt.queuedOne', '1 message in queue')
          : t('prompt.queuedMany', '{{count}} messages in queue', { count })}
        {paused && (
          <span data-testid="queue-paused" className="text-foreground font-medium">
            {' · '}
            {t('prompt.queuePaused', 'Paused')}
          </span>
        )}
      </span>
      {controls && (
        <>
          <QueueIconButton
            testId="queue-toggle-pause"
            label={
              paused
                ? t('prompt.resumeQueue', 'Resume the queue')
                : t('prompt.pauseQueue', 'Pause the queue: nothing is sent until you resume it')
            }
            onClick={() => controls.setPaused(!paused)}
          >
            {paused ? <Play className="icon-sm" /> : <Pause className="icon-sm" />}
          </QueueIconButton>
          <QueueIconButton
            testId="queue-clear"
            label={t('prompt.clearQueue', 'Clear the queue')}
            onClick={() => setConfirmClear(true)}
          >
            <Trash2 className="icon-sm" />
          </QueueIconButton>
          <ConfirmDialog
            open={confirmClear}
            onOpenChange={setConfirmClear}
            title={t('prompt.clearQueueTitle', 'Clear the queue?')}
            description={t(
              'prompt.clearQueueDescription',
              'Its messages are deleted without being sent.',
            )}
            cancelLabel={t('common.cancel', 'Cancel')}
            confirmLabel={t('prompt.clearQueue', 'Clear the queue')}
            onCancel={() => setConfirmClear(false)}
            onConfirm={() => {
              setConfirmClear(false);
              controls.clear();
            }}
          />
        </>
      )}
    </div>
  );
}

interface QueueListProps {
  messages: QueuedMessage[];
  controls: QueueControls | undefined;
  onOpenImages: (message: QueuedMessage) => void;
}

function QueueList({ messages, controls, onOpenImages }: QueueListProps) {
  const { t } = useTranslation();
  const editing = useQueueEditing(t, controls?.edit);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = listRef.current;
    return element ? autoScrollForElements({ element }) : undefined;
  }, []);

  const ids = messages.map(({ id }) => id);
  const move = (change: Parameters<typeof idsAfterMove>[1]) => {
    const next = idsAfterMove(ids, change);
    if (next !== ids) controls?.reorder(next);
  };
  const step = (movedId: string, by: -1 | 1) => {
    const targetId = ids[ids.indexOf(movedId) + by];
    if (targetId) move({ movedId, targetId, edge: by === -1 ? 'top' : 'bottom' });
  };

  return (
    // Five rows and part of the sixth, which shows that there is more to scroll to.
    <div
      ref={listRef}
      data-testid="queue-list"
      className="divide-border max-h-[12.25rem] divide-y overflow-y-auto overscroll-contain *:bg-transparent"
    >
      {messages.map((message) => (
        <QueueItem
          key={message.id}
          message={message}
          editing={editing}
          controls={controls}
          canReorder={!!controls && messages.length > 1}
          onMove={move}
          onStep={step}
          onOpenImages={onOpenImages}
        />
      ))}
    </div>
  );
}

/**
 * The queued follow-ups above the prompt box, with their image viewer. The
 * viewer is held outside the list, so it stays open when the agent takes the
 * message meanwhile.
 */
export function PromptQueue({
  queuedCount,
  queuedMessages,
  queueLoading,
  queuePaused = false,
  controls,
}: PromptQueueProps) {
  const { t } = useTranslation();
  const { openLightbox, lightbox } = useImageLightbox();
  const count = queuedMessages.length > 0 ? queuedMessages.length : queuedCount;
  return (
    <>
      {lightbox}
      {count > 0 && (
        <div
          data-testid="queue-indicator"
          className="border-border/40 mb-2 space-y-1 rounded-md border px-2.5 py-1.5"
        >
          <QueueHeader count={count} paused={queuePaused} controls={controls} />
          {queueLoading && queuedMessages.length === 0 ? (
            <div className="border-border/60 bg-background/60 text-muted-foreground flex items-center gap-2 rounded-md border border-dashed px-3 py-2 text-xs">
              <Spinner size="xs" />
              {t('prompt.loadingQueuedMessages', 'Loading queued messages...')}
            </div>
          ) : (
            <QueueList
              messages={queuedMessages}
              controls={controls}
              onOpenImages={(message) => openLightbox(queuedLightboxImages(message), 0)}
            />
          )}
        </div>
      )}
    </>
  );
}
