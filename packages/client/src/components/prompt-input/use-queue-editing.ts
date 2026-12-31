import type { QueuedMessage } from '@funny/shared';
import type { TFunction } from 'i18next';
import { useCallback, useState } from 'react';

import { toast } from '@/components/ui/toast';

/** Which queued message is being edited, and the text typed so far. */
export function useQueueEditing(
  t: TFunction,
  onSave: ((messageId: string, content: string) => void) | undefined,
) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingContent, setEditingContent] = useState('');

  const startEdit = useCallback((message: QueuedMessage) => {
    setEditingId(message.id);
    setEditingContent(message.content);
  }, []);

  const cancelEdit = useCallback(() => {
    setEditingId(null);
    setEditingContent('');
  }, []);

  const saveEdit = useCallback(
    (messageId: string) => {
      if (!editingContent.trim()) {
        toast.warning(t('prompt.emptyPrompt', 'Please enter a prompt before sending'));
        return;
      }
      onSave?.(messageId, editingContent);
      cancelEdit();
    },
    [editingContent, onSave, cancelEdit, t],
  );

  return { editingId, editingContent, setEditingContent, startEdit, cancelEdit, saveEdit };
}

export type QueueEditing = ReturnType<typeof useQueueEditing>;
