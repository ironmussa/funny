/**
 * The owner's switch that lets messages from their other threads reach this
 * thread's agent without being held first (openspec thread-to-thread-messages).
 * Off until the owner turns it on; shown to the owner only.
 */
import { useTranslation } from 'react-i18next';

import { DropdownMenuCheckboxItem } from '@/components/ui/dropdown-menu';
import { setThreadDirectMessages } from '@/data/threads/actions';
import { useThreadById } from '@/data/threads/hooks';
import { useAuthStore } from '@/stores/auth-store';

export function DirectMessagesItem({ threadId }: { threadId: string }) {
  const { t } = useTranslation();
  const thread = useThreadById(threadId);
  const selfUserId = useAuthStore((s) => s.user?.id ?? null);
  if (!thread || thread.userId !== selfUserId) return null;
  const direct = !!thread.acceptsThreadMessages;
  return (
    <DropdownMenuCheckboxItem
      checked={direct}
      onCheckedChange={(checked) => void setThreadDirectMessages(threadId, checked === true)}
      className="cursor-pointer"
      data-testid="header-menu-direct-thread-messages"
    >
      {t('threadMessages.directMenu', 'Take messages from other threads directly')}
    </DropdownMenuCheckboxItem>
  );
}
