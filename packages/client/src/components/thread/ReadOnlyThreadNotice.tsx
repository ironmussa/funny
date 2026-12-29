import type { Thread } from '@funny/shared';
import { Lock, SquarePen } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { LabelBadge } from '@/components/ui/label-badge';
import { useContinueInNewThread } from '@/hooks/use-continue-in-new-thread';
import { isReadOnlyThread } from '@/lib/thread-variant';

/**
 * Above the composer of a read-only thread: its agent cannot change files, said
 * before the user asks for a change, and the way to one that can.
 */
export function ReadOnlyThreadNotice({
  thread,
}: {
  thread: Pick<Thread, 'id' | 'projectId' | 'title' | 'readOnly'>;
}) {
  if (!isReadOnlyThread(thread)) return null;
  return <Notice thread={thread} />;
}

function Notice({ thread }: { thread: Pick<Thread, 'id' | 'projectId' | 'title'> }) {
  const { t } = useTranslation();
  const continueInNewThread = useContinueInNewThread(thread);
  return (
    // The composer's own frame, so both line up.
    <div className="px-3 py-2 sm:px-4" data-testid="read-only-thread-notice">
      <div className="text-muted-foreground mx-auto flex w-full max-w-3xl flex-wrap items-center gap-2 text-xs">
        <LabelBadge tone="neutral">
          <Lock className="size-2.5 shrink-0" aria-hidden />
          {t('readOnlyThread.label')}
        </LabelBadge>
        <span className="min-w-0 flex-1">{t('readOnlyThread.description')}</span>
        {continueInNewThread && (
          <Button
            size="xs"
            variant="outline"
            onClick={() => continueInNewThread()}
            data-testid="read-only-thread-continue"
          >
            <SquarePen className="icon-xs" />
            {t('readOnlyThread.continue')}
          </Button>
        )}
      </div>
    </div>
  );
}
