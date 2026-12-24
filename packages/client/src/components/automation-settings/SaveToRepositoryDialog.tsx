import type { Automation } from '@funny/shared';
import { REPO_AUTOMATIONS_DIR, repoAutomationId } from '@funny/shared/contracts/automations';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { saveToRepository } from '@/data/automations/actions';

/** The identifier a name suggests: "Código muerto" → "codigo-muerto". */
export function suggestedId(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 64)
    .replace(/^-+|-+$/g, '');
}

/** Offers an automation as a file of the repository, with a pull request. */
export function SaveToRepositoryDialog({
  automation,
  onClose,
}: {
  automation: Automation;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [id, setId] = useState(() => suggestedId(automation.name));
  const [saving, setSaving] = useState(false);
  const valid = repoAutomationId.safeParse(id).success;

  const save = async () => {
    setSaving(true);
    const saved = await saveToRepository(automation.id, id);
    setSaving(false);
    // A refused one keeps the dialog open: another identifier may do.
    if (saved.isOk()) onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg" data-testid="automation-save-dialog">
        <DialogHeader>
          <DialogTitle>{t('repoAutomations.save.title', { name: automation.name })}</DialogTitle>
          <DialogDescription>{t('repoAutomations.save.explain')}</DialogDescription>
        </DialogHeader>
        <div>
          <label htmlFor="automation-save-id" className="settings-label">
            {t('repoAutomations.save.id')}
          </label>
          <Input
            id="automation-save-id"
            mono
            size="sm"
            data-testid="automation-save-id"
            aria-invalid={!valid}
            value={id}
            onChange={(event) => setId(event.target.value)}
          />
          <p className="text-muted-foreground mt-1 text-xs">{t('repoAutomations.save.idHint')}</p>
          <p className="text-muted-foreground mt-1 truncate font-mono text-xs">
            {REPO_AUTOMATIONS_DIR}/{id}.yaml
          </p>
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            size="sm"
            data-testid="automation-save-cancel"
            onClick={onClose}
          >
            {t('common.cancel')}
          </Button>
          <Button
            size="sm"
            disabled={!valid}
            loading={saving}
            data-testid="automation-save-confirm"
            onClick={() => void save()}
          >
            {t('repoAutomations.save.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
