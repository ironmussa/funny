/**
 * The caller's 5-hour account usage reached their factory's threshold (issue
 * #799): why nothing new starts, and until when. Nothing was cut and nobody has
 * to act, so it offers no button; the threshold is in the factory's settings.
 */
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import type { FactorySettings } from '@/lib/api/factory';
import { accountUsageText } from '@/lib/factory-run-labels';

export function FactoryAccountUsageBanner({
  usageHold,
  testId,
}: {
  usageHold: NonNullable<FactorySettings['usageHold']>;
  testId: string;
}) {
  const { t } = useTranslation();
  return (
    <Alert variant="warning" className="mx-4 my-2 w-auto" data-testid={testId}>
      <AlertDescription>
        <div className="flex flex-col gap-2">
          <p className="font-medium">
            {t('factory.accountUsage.title', 'No new runs start: {{usage}}', {
              usage: accountUsageText(t, usageHold.resetsAt),
            })}
          </p>
          <p>
            {t(
              'factory.accountUsage.body',
              'The account has used {{used}}% of its 5-hour window, and this factory starts nothing new from {{threshold}}%. Runs in progress go on, and queued ones start by themselves when the usage goes down.',
              { used: Math.floor(usageHold.utilization), threshold: usageHold.threshold },
            )}
          </p>
        </div>
      </AlertDescription>
    </Alert>
  );
}
