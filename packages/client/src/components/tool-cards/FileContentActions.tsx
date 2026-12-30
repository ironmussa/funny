import { Download } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { PreviewModeToggle } from '@/components/PreviewModeToggle';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { downloadBlob } from '@/lib/download-blob';

import { FileCopyButton } from './FileCopyButton';

/** The end of a file's bar in a Read or Write card: its type, preview, download and copy. */
export function FileContentActions({
  ext,
  content,
  markdown,
  downloadName,
  testIdPrefix,
}: {
  ext: string;
  content: string;
  /** Set for a Markdown file: whether it is rendered, and the switch to its source. */
  markdown?: { rendered: boolean; onToggle: () => void };
  /** Offers the download under this name. Leave it out when `content` may be part of the file. */
  downloadName?: string;
  testIdPrefix: string;
}) {
  const { t } = useTranslation();
  const downloadLabel = t('tools.download', 'Download');
  return (
    <div className="flex shrink-0 items-center gap-1">
      {ext && (
        <Badge variant="subtle" size="xs" corners="square" weight="normal" mono>
          {ext}
        </Badge>
      )}
      {markdown && (
        <PreviewModeToggle
          previewing={markdown.rendered}
          onToggle={markdown.onToggle}
          size="icon-xs"
          tooltipSide="left"
          testId={`${testIdPrefix}-toggle-markdown`}
        />
      )}
      {downloadName && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="muted"
              size="icon-xs"
              onClick={() =>
                downloadBlob(
                  new Blob([content], { type: 'text/plain;charset=utf-8' }),
                  downloadName,
                )
              }
              data-testid={`${testIdPrefix}-download`}
              aria-label={downloadLabel}
            >
              <Download className="icon-sm" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="left">{downloadLabel}</TooltipContent>
        </Tooltip>
      )}
      <FileCopyButton content={content} testId={`${testIdPrefix}-copy`} stopPropagation />
    </div>
  );
}
