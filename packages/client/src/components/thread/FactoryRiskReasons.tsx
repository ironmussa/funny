/**
 * Why the factory holds a high-risk change, for the member who approves it:
 * the reasons about the whole change first, then what its diff weakens, by
 * kind and file. Used by the approval dialog and the request card in a thread.
 */
import type { TFunction } from 'i18next';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { PRBadge } from '@/components/PRBadge';
import { FileChip } from '@/components/ui/chip';
import { groupRiskReasons, type RiskFindingKind } from '@/lib/factory-risk-reasons';
import { pullRequestNumber } from '@/lib/pull-request-url';

function kindTitle(t: TFunction, kind: RiskFindingKind): string {
  const titles: Record<RiskFindingKind, string> = {
    'test-file-removed': t('factory.riskReasons.testFileRemoved', 'Test files removed'),
    'test-case-removed': t('factory.riskReasons.testCaseRemoved', 'Tests removed'),
    'skip-marker': t('factory.riskReasons.skipMarker', 'Tests skipped'),
    'focus-marker': t('factory.riskReasons.focusMarker', 'Tests that run alone'),
    'coverage-threshold': t('factory.riskReasons.coverageThreshold', 'Coverage limits lowered'),
    'ci-workflow': t('factory.riskReasons.ciWorkflow', 'CI workflows changed'),
    'test-change-unreadable': t(
      'factory.riskReasons.testChangeUnreadable',
      'Test changes that could not be read',
    ),
  };
  return titles[kind];
}

/** The server's reasons that name one file: what it says before the path, the path, the rest. */
const FILE_REASON =
  /^(touches a sensitive path: |changes a script that installing runs: )(\S+)(.*)$/s;

function GeneralReason({ reason }: { reason: string }) {
  const [, before, path, after] = FILE_REASON.exec(reason) ?? [];
  if (!path) return reason;
  return (
    <>
      {before}
      <FileChip name={path} type="file" wrap />
      {after}
    </>
  );
}

export function FactoryRiskReasons({
  reasons,
  prUrl,
  testId,
}: {
  reasons: readonly string[];
  /** Where to read the reasons the stored list left out. */
  prUrl: string | null;
  testId: string;
}) {
  const { t } = useTranslation();
  const { general, findings, more } = useMemo(() => groupRiskReasons(reasons), [reasons]);
  const prNumber = pullRequestNumber(prUrl);
  return (
    <div className="text-foreground space-y-3 text-xs leading-snug" data-testid={testId}>
      {general.length > 0 && (
        <ul className="marker:text-muted-foreground list-disc space-y-1 pl-4">
          {general.map((reason) => (
            <li key={reason} className="wrap-anywhere">
              <GeneralReason reason={reason} />
            </li>
          ))}
        </ul>
      )}
      {findings.map(({ kind, files }) => (
        <section key={kind} className="space-y-1.5" data-testid={`${testId}-${kind}`}>
          <h4 className="font-medium">{kindTitle(t, kind)}</h4>
          <ul className="space-y-2">
            {files.map(({ path, details }) => (
              <li key={path} className="space-y-1">
                <FileChip name={path} type="file" wrap />
                {details.length > 0 && (
                  <ul className="marker:text-muted-foreground list-disc space-y-1 pl-4">
                    {details.map((detail) => (
                      <li key={detail} className="wrap-anywhere">
                        {detail}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {more > 0 && (
        <p className="text-muted-foreground flex flex-wrap items-center gap-x-2">
          {t('factory.riskReasons.more', 'and {{count}} more reasons', { count: more })}
          {prUrl && prNumber !== null && (
            <>
              {t('factory.riskReasons.seeChanges', 'See the changes in')}
              <PRBadge
                prNumber={prNumber}
                prUrl={`${prUrl}/files`}
                data-testid={`${testId}-changes`}
              />
            </>
          )}
        </p>
      )}
    </div>
  );
}
