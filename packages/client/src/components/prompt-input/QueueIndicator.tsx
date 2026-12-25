import type { QueuedMessage } from '@funny/shared';
import { Check, ImageIcon, ListOrdered, Pencil, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useImageLightbox } from '@/hooks/use-image-lightbox';
import { queuedLightboxImages } from '@/lib/image-attachment-url';

import { useQueueEditing, type QueueEditing } from './use-queue-editing';

interface QueueIconButtonProps {
  testId: string;
  label: string;
  onClick: () => void;
  disabled: boolean;
  variant?: 'ghost-destructive' | 'muted-strong';
  className?: string;
  children: React.ReactNode;
}

function QueueIconButton({
  testId,
  label,
  onClick,
  disabled,
  variant,
  className,
  children,
}: QueueIconButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          data-testid={testId}
          type="button"
          variant={variant}
          size="icon-xs"
          onClick={onClick}
          disabled={disabled}
          aria-label={label}
          className={className}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function BusyIcon({ busy, children }: { busy: boolean; children: React.ReactNode }) {
  return busy ? <Spinner size="xs" /> : children;
}

function QueueIndex({ index }: { index: number }) {
  return (
    <span className="text-muted-foreground text-2xs shrink-0 font-medium tracking-wide uppercase">
      #{index + 1}
    </span>
  );
}

interface QueueImagesProps {
  messageId: string;
  count: number;
  onOpen: () => void;
}

/** The images that go with a queued message: an icon with their count, which opens the viewer. */
function QueueImages({ messageId, count, onOpen }: QueueImagesProps) {
  const { t } = useTranslation();
  const label = t('prompt.queuedImages', '{{count}} image(s) attached', { count });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          data-testid={`queue-images-${messageId}`}
          type="button"
          variant="muted"
          size="3xs"
          onClick={onOpen}
          aria-label={label}
          className="shrink-0"
        >
          <ImageIcon className="icon-xs" />
          {count}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

interface QueueItemProps {
  message: QueuedMessage;
  index: number;
  queue: QueueEditing;
  onOpenImages: (message: QueuedMessage) => void;
}

function QueueItemEditor({ message, index, queue }: QueueItemProps) {
  const { t } = useTranslation();
  const isBusy = queue.busyId === message.id;
  return (
    <div className="flex items-center gap-2">
      <QueueIndex index={index} />
      <Input
        size="xs"
        data-testid={`queue-edit-textarea-${message.id}`}
        value={queue.editingContent}
        onChange={(event) => queue.setEditingContent(event.target.value)}
        disabled={isBusy}
        className="flex-1"
      />
      <div className="flex shrink-0 items-center gap-0.5">
        <QueueIconButton
          testId={`queue-save-${message.id}`}
          label={t('prompt.saveQueuedMessage', 'Save')}
          onClick={() => queue.saveEdit(message.id)}
          disabled={isBusy}
          variant="muted-strong"
        >
          <BusyIcon busy={isBusy}>
            <Check className="icon-xs" />
          </BusyIcon>
        </QueueIconButton>
        <QueueIconButton
          testId={`queue-cancel-edit-${message.id}`}
          label={t('prompt.cancelQueuedEdit', 'Cancel')}
          variant="muted-strong"
          onClick={queue.cancelEdit}
          disabled={isBusy}
        >
          <X className="icon-xs" />
        </QueueIconButton>
      </div>
    </div>
  );
}

function QueueItemView({ message, index, queue, onOpenImages }: QueueItemProps) {
  const { t } = useTranslation();
  const isBusy = queue.busyId === message.id;
  const actionsDisabled = isBusy || message.id.startsWith('preview-queued-message:');
  return (
    <div className="flex items-center gap-2">
      <QueueIndex index={index} />
      <Tooltip>
        <TooltipTrigger asChild>
          <p className="text-muted-foreground min-w-0 flex-1 truncate text-xs">{message.content}</p>
        </TooltipTrigger>
        <TooltipContent className="max-w-[min(36rem,calc(100vw-2rem))] break-words">
          {message.content}
        </TooltipContent>
      </Tooltip>
      {message.imageCount ? (
        <QueueImages
          messageId={message.id}
          count={message.imageCount}
          onOpen={() => onOpenImages(message)}
        />
      ) : null}
      <div className="flex shrink-0 items-center gap-0.5">
        <QueueIconButton
          testId={`queue-edit-${message.id}`}
          label={t('prompt.editQueuedMessage', 'Edit')}
          variant="muted-strong"
          onClick={() => queue.startEdit(message)}
          disabled={actionsDisabled}
        >
          <Pencil className="icon-xs" />
        </QueueIconButton>
        <QueueIconButton
          testId={`queue-delete-${message.id}`}
          label={t('prompt.deleteQueuedMessage', 'Delete')}
          variant="ghost-destructive"
          onClick={() => queue.deleteMessage(message.id)}
          disabled={actionsDisabled}
        >
          <BusyIcon busy={isBusy}>
            <Trash2 className="icon-xs" />
          </BusyIcon>
        </QueueIconButton>
      </div>
    </div>
  );
}

interface QueueIndicatorProps {
  queuedCount: number;
  queuedMessages: QueuedMessage[];
  queueLoading: boolean;
  queue: QueueEditing;
  /** Show a queued message's images in the viewer. */
  onOpenImages: (message: QueuedMessage) => void;
}

/** Queued follow-up messages shown above the prompt box. */
function QueueIndicator({
  queuedCount,
  queuedMessages,
  queueLoading,
  queue,
  onOpenImages,
}: QueueIndicatorProps) {
  const { t } = useTranslation();
  if (queuedCount === 0 && queuedMessages.length === 0) return null;
  const count = queuedMessages.length > 0 ? queuedMessages.length : queuedCount;

  return (
    <div
      data-testid="queue-indicator"
      className="border-border/40 mb-2 space-y-2 rounded-md border px-2.5 py-2"
    >
      <div className="flex items-center gap-1.5">
        <ListOrdered className="icon-xs text-muted-foreground shrink-0" />
        <span className="text-muted-foreground text-xs">
          {count === 1
            ? t('prompt.queuedOne', '1 message in queue')
            : t('prompt.queuedMany', '{{count}} messages in queue', { count })}
        </span>
      </div>

      {queueLoading && queuedMessages.length === 0 ? (
        <div className="border-border/60 bg-background/60 text-muted-foreground flex items-center gap-2 rounded-md border border-dashed px-3 py-2 text-xs">
          <Spinner size="xs" />
          {t('prompt.loadingQueuedMessages', 'Loading queued messages...')}
        </div>
      ) : (
        <div className="divide-border divide-y *:bg-transparent">
          {queuedMessages.map((message, index) => {
            const Row = queue.editingId === message.id ? QueueItemEditor : QueueItemView;
            return (
              <div
                key={message.id}
                data-testid={`queue-item-${message.id}`}
                className="bg-transparent px-1 py-1 first:pt-0 last:pb-0"
              >
                <Row message={message} index={index} queue={queue} onOpenImages={onOpenImages} />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface PromptQueueProps extends Pick<
  QueueIndicatorProps,
  'queuedCount' | 'queuedMessages' | 'queueLoading'
> {
  onQueueEditSave?: (messageId: string, content: string) => void;
  onQueueDelete?: (messageId: string) => void;
}

/**
 * The composer's queue with its image viewer. The viewer is held outside the
 * list, so it stays open when the agent takes the message meanwhile.
 */
export function PromptQueue({ onQueueEditSave, onQueueDelete, ...list }: PromptQueueProps) {
  const { t } = useTranslation();
  const queue = useQueueEditing({ t, onQueueEditSave, onQueueDelete });
  const { openLightbox, lightbox } = useImageLightbox();
  return (
    <>
      {lightbox}
      <QueueIndicator
        {...list}
        queue={queue}
        onOpenImages={(message) => openLightbox(queuedLightboxImages(message), 0)}
      />
    </>
  );
}
