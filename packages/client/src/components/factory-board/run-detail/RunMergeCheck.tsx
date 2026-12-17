/**
 * What a merged run's change became in the 14 days after its merge (openspec
 * factory-outcomes-over-time, D5/D9): still watched, held, or the signal that
 * marked it, linked to the issue or commit. It changes nothing on the run.
 */
import type { FactoryMergeCheck } from '@funny/shared/contracts/factory-outcomes';
import { useTranslation } from 'react-i18next';

import type { FactoryQueueRun } from '@/lib/api/factory';

import { DetailSection } from './sections';

/** Where the signal is on the host, from the run's pull request URL; null when unknown. */
function signalUrl(prUrl: string | null, check: FactoryMergeCheck): string | null {
  const repoUrl = prUrl?.replace(/\/pull\/\d+.*$/, '');
  if (!repoUrl || repoUrl === prUrl || !check.signalRef) return null;
  if (check.signal === 'reverted') return `${repoUrl}/commit/${check.signalRef}`;
  return `${repoUrl}/issues/${check.signalRef}`;
}

function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

type Translate = ReturnType<typeof useTranslation>['t'];

/** The sentence that says what the merge became. */
function resultText(t: Translate, check: FactoryMergeCheck): string {
  if (check.state === 'watching') {
    return t('factoryRunDetail.durability.watching', 'Watched until {{until}}: nothing seen yet.', {
      until: formatDay(check.watchUntil),
    });
  }
  if (check.state === 'held') {
    return t(
      'factoryRunDetail.durability.held',
      'Held: nothing undid it in the 14 days after its merge.',
    );
  }
  const signals: Record<NonNullable<FactoryMergeCheck['signal']>, string> = {
    reverted: t('factoryRunDetail.durability.reverted', 'Its merge was reverted'),
    reopened: t('factoryRunDetail.durability.reopened', 'Its issue was reopened'),
    follow_up: t('factoryRunDetail.durability.followUp', 'A follow-up issue mentions it'),
  };
  const what = check.signal ? signals[check.signal] : '';
  const when = check.signalAt ? ` (${formatDay(check.signalAt)})` : '';
  return `${what}${when}.`;
}

export function RunMergeCheck({ run }: { run: FactoryQueueRun }) {
  const { t } = useTranslation();
  const check = run.mergeCheck;
  if (!check) return null;
  const url = signalUrl(run.prUrl, check);
  const text = resultText(t, check);
  return (
    <DetailSection
      id="durability"
      title={t('factoryRunDetail.durability.title', 'After its merge')}
    >
      <p data-testid="factory-run-detail-durability">
        {text}{' '}
        {check.state === 'regressed' && url && (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="text-primary underline-offset-2 hover:underline"
            data-testid="factory-run-detail-durability-link"
          >
            {check.signal === 'reverted'
              ? check.signalRef?.slice(0, 7)
              : `#${check.signalRef ?? ''}`}
          </a>
        )}
      </p>
    </DetailSection>
  );
}
