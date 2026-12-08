import { FORM_MAX_SOURCE_LENGTH } from '@funny/shared/contracts/artifacts';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogCancelButton,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { createFormArtifact } from '@/data/artifacts/actions';
import type { CreatedArtifact } from '@/lib/api/artifacts';

interface Props {
  open: boolean;
  /** The project the form is filed under: the one the scope is narrowed to, if any. */
  projectId?: string;
  onOpenChange: (open: boolean) => void;
  onCreated: (created: CreatedArtifact) => void;
}

/** Make a form from a questionnaire's Markdown: pasted, or read from a file on this device. */
export function NewFormDialog({ open, projectId, onOpenChange, onCreated }: Props) {
  const { t } = useTranslation();
  const [markdown, setMarkdown] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    setBusy(true);
    setError(null);
    const result = await createFormArtifact({
      markdown,
      projectId,
      linkLabel: label.trim() || undefined,
    });
    setBusy(false);
    if (result.isErr()) {
      setError(result.error.message);
      return;
    }
    setMarkdown('');
    setLabel('');
    onOpenChange(false);
    onCreated(result.value);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl" data-testid="artifact-new-form-dialog">
        <DialogHeader>
          <DialogTitle>{t('artifacts.newFormTitle', 'New form from a questionnaire')}</DialogTitle>
          <DialogDescription>
            {t(
              'artifacts.newFormHint',
              'Paste the Markdown of a questionnaire (themes as "##", questions as "###") or choose its file. Each question becomes one screen of the form.',
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <Input
            type="file"
            accept=".md,.markdown,text/markdown,text/plain"
            data-testid="artifact-new-form-file"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void file.text().then(setMarkdown);
            }}
          />
          <Textarea
            value={markdown}
            mono
            size="sm"
            rows={12}
            maxLength={FORM_MAX_SOURCE_LENGTH}
            placeholder={'# Title\n\n## Theme\n\n### Question?\n\n>'}
            aria-label={t('artifacts.markdown', 'Questionnaire Markdown')}
            data-testid="artifact-new-form-markdown"
            onChange={(event) => setMarkdown(event.target.value)}
          />
          <Input
            value={label}
            maxLength={120}
            placeholder={t('artifacts.linkLabelPlaceholder', 'Who is it for? (optional)')}
            aria-label={t('artifacts.linkLabel', 'Who the link is for')}
            data-testid="artifact-new-form-label"
            onChange={(event) => setLabel(event.target.value)}
          />
          {error && (
            <p
              role="alert"
              className="text-destructive text-sm"
              data-testid="artifact-new-form-error"
            >
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <DialogCancelButton data-testid="artifact-new-form-cancel">
            {t('common.cancel', 'Cancel')}
          </DialogCancelButton>
          <Button
            onClick={() => void create()}
            disabled={busy || markdown.trim() === ''}
            data-testid="artifact-new-form-create"
          >
            {busy && <Spinner />}
            {t('artifacts.createForm', 'Create form and link')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
