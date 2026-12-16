import { FolderX } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { EmptyState } from '@/components/ui/empty-state';

/**
 * What Changes and History show for a thread whose worktree checkout is gone
 * (openspec `missing-worktree-state`), instead of a load error: the notice
 * under the conversation says what happened and offers the actions.
 */
export function NoWorktreeState({ testId }: { testId: string }) {
  const { t } = useTranslation();
  return (
    <EmptyState
      testId={testId}
      icon={FolderX}
      title={t('missingWorktree.panel.title')}
      description={t('missingWorktree.panel.description')}
    />
  );
}
