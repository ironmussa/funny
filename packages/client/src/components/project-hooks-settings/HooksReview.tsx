import type { ProjectHook } from '@funny/shared';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { api } from '@/lib/api';

/**
 * Asks about hook commands that came with the repository: funny runs them only
 * once the user has read and allowed them.
 */
export function HooksReview({
  projectId,
  hooks,
  onAnswered,
}: {
  projectId: string;
  hooks: ProjectHook[];
  onAnswered: () => void;
}) {
  const { t } = useTranslation();
  const review = hooks.find((hook) => hook.review)?.review;
  if (!review) return null;

  const allow = async () => {
    const result = await api.acceptHooks(projectId, review);
    if (result.isErr()) toast.error(t('hooks.reviewError'));
    // Also after a refusal: the file changed, so what is shown is old.
    onAnswered();
  };

  return (
    <Alert variant="warning" data-testid="hooks-review">
      <AlertDescription>
        <div className="flex items-center justify-between gap-3">
          <p>{t('hooks.reviewNotice')}</p>
          <Button
            variant="outline"
            size="sm"
            className="shrink-0"
            data-testid="hooks-review-allow"
            onClick={() => void allow()}
          >
            {t('hooks.reviewAllow')}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}
