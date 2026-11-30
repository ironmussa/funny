import { CircleAlert, CircleCheck, Monitor } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { EmptyState } from '@/components/ui/empty-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { toRawFileSrc } from '@/lib/raw-file-src';
import { cn } from '@/lib/utils';
import { useDesktopThreadView } from '@/stores/desktop-panel-store';
import { useThreadId } from '@/stores/thread-context';

/**
 * The Desktop panel: what the open thread's agent does on the user's desktop
 * through `funny_desktop`. The latest capture of the screen on top (taken by
 * the runner after each action that may change it) and the agent's actions
 * below, newest first.
 */
export function DesktopPane() {
  const { t } = useTranslation();
  const threadId = useThreadId();
  const { actions, frame } = useDesktopThreadView(threadId);

  if (!actions.length && !frame) {
    return (
      <EmptyState
        icon={Monitor}
        fill
        title={t('desktopPanel.emptyTitle', 'No desktop activity')}
        description={t(
          'desktopPanel.emptyDescription',
          'When this thread’s agent operates your desktop apps, you see each action and the screen here.',
        )}
        data-testid="desktop-pane-empty"
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="desktop-pane">
      <div className="border-border border-b p-2">
        {frame?.path ? (
          <img
            src={toRawFileSrc(frame.path)}
            alt={t('desktopPanel.frameAlt', 'The screen after the agent’s last action')}
            className="border-border w-full rounded-md border object-contain"
            data-testid="desktop-pane-frame"
          />
        ) : (
          <p className="text-muted-foreground text-xs" data-testid="desktop-pane-no-frame">
            {frame?.unavailable ??
              t(
                'desktopPanel.waitingFrame',
                'The screen shows here after the agent’s next action.',
              )}
          </p>
        )}
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <ol className="flex flex-col gap-1 p-2" data-testid="desktop-pane-actions">
          {[...actions].reverse().map((action) => (
            <li
              key={action.seq}
              className={cn(
                'flex items-start gap-2 rounded-md px-2 py-1 text-xs',
                !action.ok && 'text-destructive',
              )}
              data-testid={`desktop-action-${action.seq}`}
            >
              {action.ok ? (
                <CircleCheck className="text-muted-foreground mt-0.5 size-3.5 shrink-0" />
              ) : (
                <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
              )}
              <span className="min-w-0 flex-1 break-words">
                {action.label}
                {action.app ? <span className="text-muted-foreground"> · {action.app}</span> : null}
                {action.error ? (
                  <span className="text-muted-foreground"> · {action.error}</span>
                ) : null}
              </span>
              <time className="text-2xs text-muted-foreground shrink-0">
                {new Date(action.at).toLocaleTimeString()}
              </time>
            </li>
          ))}
        </ol>
      </ScrollArea>
    </div>
  );
}
