/**
 * SandboxRecoveredCard — the thread's sandbox was lost and a new one took its
 * place: from when the files it works on now are, or that there was no copy of
 * the earlier work. Posted by the sandbox runner as `sandbox:recovered`.
 */

import type { ThreadEvent } from '@funny/shared';
import { parseSandboxRecoveredEventData } from '@funny/shared/contracts/sandbox-recovered';
import { History, TriangleAlert } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useMinuteTick } from '@/hooks/use-minute-tick';
import { timeAgo } from '@/lib/thread-utils';

export const SandboxRecoveredCard = memo(function SandboxRecoveredCard({
  event,
}: {
  event: ThreadEvent;
}) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  const data = parseSandboxRecoveredEventData(event.data);
  if (!data) return null;

  return (
    <div
      className="border-border bg-secondary space-y-1 rounded-lg border px-3 py-2 text-xs"
      data-testid={`sandbox-recovered-card-${event.id}`}
    >
      <div className="flex items-center gap-2">
        {data.found ? (
          <History className="text-muted-foreground icon-sm shrink-0" />
        ) : (
          <TriangleAlert className="text-status-warning icon-sm shrink-0" />
        )}
        <span className="text-foreground font-medium">
          {data.found
            ? t('thread.sandboxRecovered.title', 'Work recovered in a new sandbox')
            : t('thread.sandboxRecovered.noCopyTitle', 'New sandbox, without the earlier work')}
        </span>
        {event.createdAt && (
          <span className="thread-timestamp text-muted-foreground ml-auto">
            {timeAgo(event.createdAt, t, now)}
          </span>
        )}
      </div>
      <p className="text-muted-foreground">
        {data.found
          ? t('thread.sandboxRecovered.from', {
              defaultValue:
                'The previous sandbox was lost. Its files are back as they were on {{date}}. Files ignored by git are not copied.',
              date: new Date(data.savedAt).toLocaleString(),
            })
          : t(
              'thread.sandboxRecovered.noCopy',
              'The previous sandbox was lost and GitHub has no copy of its work. This one starts from the repository.',
            )}
      </p>
    </div>
  );
});
