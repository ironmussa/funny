/**
 * The incident that pauses the caller's issue factory (change
 * factory-agent-roles): its repository's base branch turned red after a
 * factory merge, so no factory on it admits issues. Shows what the factory
 * found (the merge it points at and the revert it opened) and lets a member
 * close the incident, which resumes admissions; it also closes by itself when
 * the base branch is green again. Before that, its failed checks run again
 * (openspec factory-flaky-base-recheck): the banner says which, and offers to
 * close it only when new issues wait for the answer.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { closeFactoryIncident } from '@/data/factory/actions';
import type { FactorySettings } from '@/lib/api/factory';
import { toastError } from '@/lib/toast-error';

type Incident = NonNullable<FactorySettings['incident']>;

/** An http(s) link, or null: only links GitHub gave are shown as links. */
const safeUrl = (url: string | undefined) => (url && /^https:\/\//.test(url) ? url : null);

/**
 * Whether an incident pauses its factory. It does not while the checks that run
 * again had already passed on the same commit.
 */
export const incidentPauses = (incident: Incident | null | undefined) =>
  !!incident && incident.recheck?.holds !== false;

function IncidentRecheck({
  incident,
  recheck,
  testIdPrefix,
}: {
  incident: Incident;
  recheck: NonNullable<Incident['recheck']>;
  testIdPrefix: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      <p>
        {t(
          'factory.incident.recheckTitle',
          'The base branch {{branch}} of {{repo}} failed after a factory merge. Its failed checks run again, in case the failure is flaky: {{checks}}.',
          {
            branch: incident.baseBranch,
            repo: incident.repo,
            checks: recheck.checks.join(', '),
          },
        )}
      </p>
      <p data-testid={`${testIdPrefix}-recheck`}>
        {recheck.holds
          ? t('factory.incident.recheckHolds', 'No new issue starts until the re-run ends.')
          : t(
              'factory.incident.recheckGoesOn',
              'They had already passed on the same commit, so the factory keeps working.',
            )}
      </p>
    </>
  );
}

function IncidentFinding({ incident, testIdPrefix }: { incident: Incident; testIdPrefix: string }) {
  const { t } = useTranslation();
  const result = incident.result;
  if (!result) {
    return (
      <p>
        {t('factory.incident.investigating', 'The factory is looking for the merge that broke it.')}
      </p>
    );
  }
  const culprit = safeUrl(result.culpritPrUrl);
  const revert = safeUrl(result.revertPrUrl);
  if (result.decision !== 'revert' || !culprit) {
    return (
      <p data-testid={`${testIdPrefix}-finding`}>
        {t(
          'factory.incident.unknown',
          'The factory could not name the merge that broke it: {{reason}}',
          {
            reason: result.reason,
          },
        )}
      </p>
    );
  }
  return (
    <p data-testid={`${testIdPrefix}-finding`}>
      {t('factory.incident.culprit', 'It points at')}{' '}
      <a
        className="underline"
        href={culprit}
        target="_blank"
        rel="noreferrer"
        data-testid={`${testIdPrefix}-culprit`}
      >
        {culprit.replace('https://github.com/', '')}
      </a>
      {'. '}
      {revert ? (
        <a
          className="underline"
          href={revert}
          target="_blank"
          rel="noreferrer"
          data-testid={`${testIdPrefix}-revert`}
        >
          {t('factory.incident.revert', 'Review and merge the revert')}
        </a>
      ) : (
        t(
          'factory.incident.noRevert',
          'A revert could not be opened: fix the branch, or revert it by hand.',
        )
      )}
    </p>
  );
}

export function ProjectFactoryIncident({
  projectId,
  incident,
  testIdPrefix = 'settings-factory-incident',
}: {
  projectId: string;
  incident: Incident;
  /** Prefix of the test ids, so the banner can show in more than one screen. */
  testIdPrefix?: string;
}) {
  const { t } = useTranslation();
  const [closing, setClosing] = useState(false);
  const close = () => {
    setClosing(true);
    void closeFactoryIncident(projectId)
      .andTee(() => toast.success(t('factory.toast.incidentClosed', 'Incident closed')))
      .orTee((error) => toastError(error, 'factory'))
      .match(
        () => setClosing(false),
        () => setClosing(false),
      );
  };

  const recheck = incident.recheck;
  const pauses = incidentPauses(incident);
  const variant = recheck ? (pauses ? 'warning' : 'default') : 'destructive';

  return (
    <Alert variant={variant} className="mx-4 my-2 w-auto" data-testid={`${testIdPrefix}`}>
      <AlertDescription>
        <div className="flex flex-col gap-2">
          {recheck ? (
            <IncidentRecheck incident={incident} recheck={recheck} testIdPrefix={testIdPrefix} />
          ) : (
            <>
              <p>
                {t(
                  'factory.incident.title',
                  'The base branch {{branch}} of {{repo}} is red after a factory merge. No new issue starts until it is green again.',
                  { branch: incident.baseBranch, repo: incident.repo },
                )}
              </p>
              <IncidentFinding incident={incident} testIdPrefix={testIdPrefix} />
            </>
          )}
          {pauses && (
            <div>
              <Button
                size="xs"
                variant="outline"
                disabled={closing}
                data-testid={`${testIdPrefix}-close`}
                onClick={close}
              >
                {t('factory.incident.close', 'Close incident and resume')}
              </Button>
            </div>
          )}
        </div>
      </AlertDescription>
    </Alert>
  );
}
