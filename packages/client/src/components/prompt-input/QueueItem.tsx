import type { QueuedMessage } from '@funny/shared';
import { Check, GripVertical, ImageIcon, Pencil, SendHorizontal, Trash2, X } from 'lucide-react';
import { useMemo, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { QueueControls } from '@/hooks/use-prompt-queue';
import { useQueueReorder } from '@/hooks/use-queue-reorder';
import { queuedPreview } from '@/lib/queued-preview';
import { cn } from '@/lib/utils';

import { QueueIconButton } from './QueueIconButton';
import { QueueOrigin } from './QueueOrigin';
import type { QueueEditing } from './use-queue-editing';

/** Shown only while a row is pointed at or reached with the keyboard; `hidden` is the opposite. */
const ON_ROW_HOVER = {
  shown:
    'opacity-0 group-hover/queue-item:opacity-100 group-has-[:focus-visible]/queue-item:opacity-100',
  hidden: 'group-hover/queue-item:opacity-0 group-has-[:focus-visible]/queue-item:opacity-0',
};

/**
 * A row's actions, laid over the end of its text while the row is pointed at or
 * reached with the keyboard, like the sidebar's thread rows (`RowHoverActions`):
 * the text keeps the whole row and does not move. A touch screen, which has no
 * hover, always shows them, beside the text.
 */
const ROW_ACTIONS = cn(
  ON_ROW_HOVER.shown,
  'bg-background pointer-events-none absolute top-1/2 right-0 z-10 flex -translate-y-1/2 items-center gap-0.5 rounded-md pl-1',
  'group-hover/queue-item:pointer-events-auto group-has-[:focus-visible]/queue-item:pointer-events-auto',
  '[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:static [@media(hover:none)]:translate-y-0 [@media(hover:none)]:opacity-100',
);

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

/** Put the cursor at the end of a field that just appeared. */
function focusAtEnd(field: HTMLTextAreaElement | null) {
  if (!field) return;
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
}

function QueueItemEditor({ message, editing }: { message: QueuedMessage; editing: QueueEditing }) {
  const { t } = useTranslation();
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      editing.cancelEdit();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      editing.saveEdit(message.id);
    }
  };
  return (
    <div className="flex items-start gap-2">
      <Textarea
        ref={focusAtEnd}
        size="xs"
        data-testid={`queue-edit-textarea-${message.id}`}
        aria-label={t('prompt.editQueuedMessage', 'Edit')}
        value={editing.editingContent}
        onChange={(event) => editing.setEditingContent(event.target.value)}
        onKeyDown={handleKeyDown}
        className="field-sizing-content max-h-40 min-w-0 flex-1 resize-none"
      />
      <div className="flex shrink-0 items-center gap-0.5">
        <QueueIconButton
          testId={`queue-save-${message.id}`}
          label={t('prompt.saveQueuedMessage', 'Save')}
          onClick={() => editing.saveEdit(message.id)}
          variant="muted-strong"
        >
          <Check className="icon-xs" />
        </QueueIconButton>
        <QueueIconButton
          testId={`queue-cancel-edit-${message.id}`}
          label={t('prompt.cancelQueuedEdit', 'Cancel')}
          variant="muted-strong"
          onClick={editing.cancelEdit}
        >
          <X className="icon-xs" />
        </QueueIconButton>
      </div>
    </div>
  );
}

interface QueueItemProps {
  message: QueuedMessage;
  editing: QueueEditing;
  controls: QueueControls | undefined;
  /** There is another message to change places with. */
  canReorder: boolean;
  /** Drop a message above or below this row's. */
  onMove: (move: { movedId: string; targetId: string; edge: 'top' | 'bottom' }) => void;
  /** Move this row's message one place, from the keyboard. */
  onStep: (messageId: string, step: -1 | 1) => void;
  onOpenImages: (message: QueuedMessage) => void;
}

/** Who queued the message; while its row is pointed at, the grip that moves it. */
function QueueItemLead({
  message,
  canReorder,
  onStep,
}: Pick<QueueItemProps, 'message' | 'canReorder' | 'onStep'>) {
  const { t } = useTranslation();
  if (!canReorder) {
    return (
      <span className="text-muted-foreground flex size-4 shrink-0 items-center justify-center">
        <QueueOrigin message={message} />
      </span>
    );
  }
  const label = t('prompt.moveQueuedMessage', 'Drag to reorder, or use the arrow keys');
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    onStep(message.id, event.key === 'ArrowUp' ? -1 : 1);
  };
  return (
    <span className="text-muted-foreground relative flex size-4 shrink-0 items-center justify-center">
      <span className={cn('flex [@media(hover:none)]:opacity-100', ON_ROW_HOVER.hidden)}>
        <QueueOrigin message={message} />
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            role="button"
            tabIndex={0}
            aria-label={label}
            data-testid={`queue-move-${message.id}`}
            onKeyDown={handleKeyDown}
            className={cn(
              'absolute inset-0 flex cursor-grab items-center justify-center rounded-sm active:cursor-grabbing [@media(hover:none)]:hidden',
              ON_ROW_HOVER.shown,
            )}
          >
            <GripVertical className="icon-xs" />
          </span>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </span>
  );
}

function QueueItemView({
  message,
  editing,
  controls,
  canReorder,
  onStep,
  onOpenImages,
}: Omit<QueueItemProps, 'onMove'>) {
  const { t } = useTranslation();
  const preview = useMemo(() => queuedPreview(message.content), [message.content]);
  // The summary's stand-in row, shown until the list is loaded.
  const disabled = !controls || message.id.startsWith('preview-queued-message:');
  return (
    <div className="relative flex h-7 items-center gap-2">
      <QueueItemLead message={message} canReorder={canReorder} onStep={onStep} />
      {/* Before the text: the actions cover its end. */}
      {message.imageCount ? (
        <QueueImages
          messageId={message.id}
          count={message.imageCount}
          onOpen={() => onOpenImages(message)}
        />
      ) : null}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            data-testid={`queue-text-${message.id}`}
            onClick={() => editing.startEdit(message)}
            disabled={disabled}
            className="text-muted-foreground enabled:hover:text-foreground min-w-0 flex-1 cursor-pointer truncate text-left text-xs disabled:cursor-default"
          >
            {preview}
          </button>
        </TooltipTrigger>
        <TooltipContent className="max-w-[min(36rem,calc(100vw-2rem))]">
          <span className="line-clamp-12 break-words whitespace-pre-line">{preview}</span>
        </TooltipContent>
      </Tooltip>
      <div className={ROW_ACTIONS}>
        <QueueIconButton
          testId={`queue-send-now-${message.id}`}
          label={t('prompt.sendQueuedNow', 'Send now (interrupts the current turn)')}
          onClick={() => controls?.sendNow(message.id)}
          disabled={disabled}
        >
          <SendHorizontal className="icon-sm" />
        </QueueIconButton>
        <QueueIconButton
          testId={`queue-edit-${message.id}`}
          label={t('prompt.editQueuedMessage', 'Edit')}
          onClick={() => editing.startEdit(message)}
          disabled={disabled}
        >
          <Pencil className="icon-sm" />
        </QueueIconButton>
        <QueueIconButton
          testId={`queue-delete-${message.id}`}
          label={t('prompt.deleteQueuedMessage', 'Delete')}
          onClick={() => controls?.remove(message.id)}
          disabled={disabled}
        >
          <Trash2 className="icon-sm" />
        </QueueIconButton>
      </div>
    </div>
  );
}

/** One queued message: its row, or its editor. */
export function QueueItem({ onMove, ...props }: QueueItemProps) {
  const { message, editing } = props;
  const isEditing = editing.editingId === message.id;
  const { rowRef, isDragging, edge } = useQueueReorder({
    messageId: message.id,
    threadId: message.threadId,
    enabled: props.canReorder && !isEditing,
    onDrop: onMove,
  });
  return (
    <div
      ref={rowRef}
      data-testid={`queue-item-${message.id}`}
      className={cn(
        'group/queue-item relative bg-transparent px-1 py-1 first:pt-0 last:pb-0',
        isDragging && 'opacity-40',
      )}
    >
      {edge && (
        <div
          aria-hidden="true"
          className={cn(
            'bg-primary pointer-events-none absolute inset-x-0 z-10 h-0.5 rounded-full',
            edge === 'top' ? 'top-0' : 'bottom-0',
          )}
        />
      )}
      {isEditing ? (
        <QueueItemEditor message={message} editing={editing} />
      ) : (
        <QueueItemView {...props} />
      )}
    </div>
  );
}
