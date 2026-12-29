import type { RunnerInfo } from '@funny/shared/runner-protocol';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useTimeAgo } from '@/hooks/use-time-ago';
import { cn } from '@/lib/utils';

const OS_NAMES = new Map([
  ['linux', 'Linux'],
  ['darwin', 'macOS'],
  ['win32', 'Windows'],
]);

/** The machine a project runs on, for the tooltip of its powerline segment. */
export function ProjectRunnerDetails({ runner, path }: { runner: RunnerInfo; path?: string }) {
  const { t } = useTranslation();
  const lastSeen = useTimeAgo(runner.lastHeartbeatAt || undefined);
  const offline = runner.status === 'offline';
  return (
    <div className="space-y-1" data-testid="powerline-project-runner">
      <p className="font-medium">{t('powerline.runner.title')}</p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
        <Row label={t('powerline.runner.name')}>{runner.name}</Row>
        <Row label={t('powerline.runner.status')}>
          <span className="inline-flex items-center gap-1.5">
            <span
              className={cn(
                'size-2 shrink-0 rounded-full',
                offline ? 'bg-muted-foreground/40' : 'bg-status-success',
              )}
            />
            {offline ? t('powerline.runner.offline') : t('powerline.runner.online')}
          </span>
        </Row>
        {offline && lastSeen && <Row label={t('powerline.runner.lastSeen')}>{lastSeen}</Row>}
        <Row label={t('powerline.runner.system')}>{OS_NAMES.get(runner.os) ?? runner.os}</Row>
        {path && <Row label={t('powerline.runner.folder')}>{path}</Row>}
      </dl>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="opacity-70">{label}</dt>
      <dd className="wrap-anywhere">{children}</dd>
    </>
  );
}
