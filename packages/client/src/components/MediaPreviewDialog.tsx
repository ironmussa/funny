import { useMemo } from 'react';

import { ExpandedImageDialogContent } from '@/components/ExpandedImageDialogContent';
import { MediaPreview } from '@/components/MediaPreview';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { detectMediaKind } from '@/lib/media-preview';
import { isExternalUrl, toRawFileSrc } from '@/lib/raw-file-src';

interface MediaPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Absolute filesystem path on the runner, or an external `http(s)`/`data` URL. */
  filePath: string | null;
}

export function MediaPreviewDialog({ open, onOpenChange, filePath }: MediaPreviewDialogProps) {
  const fileName = useMemo(() => {
    if (!filePath) return undefined;
    const clean = filePath.split(/[?#]/)[0];
    const idx = clean.lastIndexOf('/');
    return idx === -1 ? clean : clean.slice(idx + 1);
  }, [filePath]);

  const src = useMemo(() => {
    if (!filePath) return null;
    // An external web/data URL loads directly; a local path streams through the
    // runner's raw-file endpoint.
    return isExternalUrl(filePath) ? filePath : toRawFileSrc(filePath);
  }, [filePath]);

  const kind = useMemo(() => detectMediaKind(fileName), [fileName]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {src &&
        filePath &&
        (kind === 'image' ? (
          <ExpandedImageDialogContent src={src} title={fileName ?? 'Preview'} resetKey={src} />
        ) : (
          <DialogContent
            compact
            className="flex max-h-[90vh] w-[90vw] max-w-5xl flex-col"
            data-testid="media-preview-dialog"
          >
            <DialogHeader>
              <DialogTitle size="sm" weight="medium" truncate>
                {fileName ?? 'Preview'}
              </DialogTitle>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-auto">
              <MediaPreview src={src} name={fileName} />
            </div>
          </DialogContent>
        ))}
    </Dialog>
  );
}
