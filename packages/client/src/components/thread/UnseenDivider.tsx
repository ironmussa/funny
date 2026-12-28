import { ArrowDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/utils';

import { CONVERSATION_DIVIDER_LABEL, ConversationDivider } from './ConversationDivider';

/** The line before the first thing written in the thread while the user was not looking at it. */
export function UnseenDivider() {
  const { t } = useTranslation();
  const label = t('thread.unseenDivider', 'New');
  return (
    <ConversationDivider aria-label={label} data-testid="thread-unseen-divider">
      <span className={cn(CONVERSATION_DIVIDER_LABEL, 'text-status-info')}>
        <ArrowDown className="size-3" aria-hidden />
        <span>{label}</span>
      </span>
    </ConversationDivider>
  );
}
