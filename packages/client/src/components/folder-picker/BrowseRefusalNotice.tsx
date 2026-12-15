import { TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

/** Why the picker could not open a folder. */
export interface BrowseRefusal {
  path: string;
  message: string;
  /** The runner refused it only for being outside $HOME: it can be allowed. */
  outsideHome: boolean;
}

interface BrowseRefusalNoticeProps {
  refusal: BrowseRefusal | null;
  home: string;
  allowing: boolean;
  onAllow: () => void;
}

/**
 * The folder picker's one message for a folder it could not open, shown in the
 * dialog instead of a toast per attempt. A folder outside the runner's home
 * folder gets "Allow this location", which saves it on the runner.
 */
export function BrowseRefusalNotice({
  refusal,
  home,
  allowing,
  onAllow,
}: BrowseRefusalNoticeProps) {
  const { t } = useTranslation();
  if (!refusal) return null;
  return (
    <div
      className="border-border bg-status-warning/10 flex items-start gap-2 border-b px-4 py-2 text-xs"
      data-testid="folder-picker-refusal"
      role="alert"
    >
      <TriangleAlert className="icon-sm text-status-warning mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">
        {refusal.outsideHome ? (
          <>
            <p className="text-foreground">
              {t('folderPicker.outsideHome', { path: refusal.path, home })}
            </p>
            <p className="text-muted-foreground mt-0.5">{t('folderPicker.outsideHomeHint')}</p>
          </>
        ) : (
          <p className="text-foreground break-all">{refusal.message}</p>
        )}
      </div>
      {refusal.outsideHome && (
        <Button
          size="xs"
          variant="outline"
          className="h-6 shrink-0"
          onClick={onAllow}
          disabled={allowing}
          data-testid="folder-picker-allow-location"
        >
          {t('folderPicker.allowLocation')}
        </Button>
      )}
    </div>
  );
}
