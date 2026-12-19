/** Delete an artifact after a confirmation: a form with its links and answers, or a board. */
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { removeArtifact } from '@/data/artifacts/actions';

export function ArtifactDeleteButton({
  artifactId,
  title,
  hint,
}: {
  artifactId: string;
  /** The confirmation's question. */
  title: string;
  /** What deleting it does. */
  hint: string;
}) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);

  const remove = async () => {
    const removed = await removeArtifact(artifactId);
    if (removed.isErr()) toast.error(removed.error.message);
  };

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setConfirming(true)}
        data-testid="artifact-delete"
      >
        <Trash2 />
        {t('common.delete', 'Delete')}
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent data-testid="artifact-delete-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{hint}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="artifact-delete-cancel">
              {t('common.cancel', 'Cancel')}
            </AlertDialogCancel>
            <AlertDialogAction onClick={() => void remove()} data-testid="artifact-delete-confirm">
              {t('common.delete', 'Delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
