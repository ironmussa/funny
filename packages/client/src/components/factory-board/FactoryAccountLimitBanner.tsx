/**
 * The account usage limit that pauses the caller's issue factories (openspec
 * factory-account-limit-pause): until when, what happens to the runs it cut,
 * and Resume now, which lifts the pause before the factory checks it lifted
 * by itself. Only a member who may steer the project is offered it.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { resumeFactoryAccountLimit } from '@/data/factory/actions';
import { useCanSteerProject } from '@/data/projects/hooks';
import type { FactorySettings } from '@/lib/api/factory';
import { accountLimitText } from '@/lib/factory-run-labels';
import { toastError } from '@/lib/toast-error';

type AccountLimit = NonNullable<FactorySettings['accountLimit']>;

export function FactoryAccountLimitBanner({
  projectId,
  accountLimit,
  testIdPrefix,
}: {
  projectId: string;
  accountLimit: AccountLimit;
  /** Prefix of the test ids, so the banner can show for more than one project. */
  testIdPrefix: string;
}) {
  const { t } = useTranslation();
  const canSteer = useCanSteerProject(projectId);
  const [resuming, setResuming] = useState(false);
  const resume = () => {
    setResuming(true);
    void resumeFactoryAccountLimit(projectId)
      .andTee(() => toast.success(t('factory.accountLimit.resumed', 'Factory resumed')))
      .orTee((error) => toastError(error, 'factory'))
      .match(
        () => setResuming(false),
        () => setResuming(false),
      );
  };

  return (
    <Alert variant="warning" className="mx-4 my-2 w-auto" data-testid={testIdPrefix}>
      <AlertDescription>
        <div className="flex flex-col gap-2">
          <p className="font-medium" data-testid={`${testIdPrefix}-title`}>
            {t('factory.accountLimit.title', 'Factory paused: {{limit}}', {
              limit: accountLimitText(t, accountLimit.resetsAt),
            })}
          </p>
          <p>
            {accountLimit.state === 'probing'
              ? t(
                  'factory.accountLimit.probing',
                  'The factory is checking whether the limit lifted: one run is continuing.',
                )
              : t(
                  'factory.accountLimit.body',
                  'Runs the limit cut wait where they stopped, with their work, and continue when it resets. Nothing new starts until then.',
                )}
          </p>
          {canSteer && (
            <Button
              size="xs"
              variant="outline"
              disabled={resuming}
              onClick={resume}
              data-testid={`${testIdPrefix}-resume`}
            >
              {t('factory.accountLimit.resume', 'Resume now')}
            </Button>
          )}
        </div>
      </AlertDescription>
    </Alert>
  );
}
