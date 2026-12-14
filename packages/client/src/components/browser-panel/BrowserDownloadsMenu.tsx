import type { WSBrowserSessionDownloadData } from '@funny/shared';
import { Download } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { urlInThread } from '@/lib/api/_core';
import { useSessionDownloads } from '@/stores/browser-downloads-store';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function outcomeText(download: WSBrowserSessionDownloadData): string {
  switch (download.outcome) {
    case 'completed':
      return formatBytes(download.bytes);
    case 'in-progress':
      return 'Downloading…';
    case 'canceled':
      return download.reason ? `Canceled: ${download.reason}` : 'Canceled';
    default:
      return download.reason ? `Failed: ${download.reason}` : 'Failed';
  }
}

/** Where the runner serves a completed download of the session (routed to the open thread's runner). */
export function downloadUrl(sessionId: string, downloadId: string): string {
  return urlInThread(
    `/api/browser-session/${encodeURIComponent(sessionId)}/downloads/${encodeURIComponent(downloadId)}`,
  );
}

/**
 * The session's downloads (openspec `browser-downloads`): a button with how
 * many there are, opening the list, newest first, with a Save link for each
 * completed one. Nothing while the session has downloaded nothing.
 */
export function BrowserDownloadsMenu({ sessionId }: { sessionId: string | null }) {
  const downloads = useSessionDownloads(sessionId);
  if (!sessionId || downloads.length === 0) return null;

  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="muted"
              size="icon-sm"
              aria-label={`Downloads (${downloads.length})`}
              className="relative"
              data-testid="browser-panel-downloads"
            >
              <Download className="icon-base" />
              <span className="bg-primary text-primary-foreground text-4xs absolute -top-0.5 -right-0.5 rounded-full px-1 leading-tight">
                {downloads.length}
              </span>
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">Downloads</TooltipContent>
      </Tooltip>
      <PopoverContent side="bottom" align="end" padding="none" className="w-80">
        <div className="border-border border-b px-3 py-2 text-sm font-semibold">Downloads</div>
        <ScrollArea className="max-h-72">
          <ul className="divide-border flex flex-col divide-y">
            {downloads.map((download) => (
              <li
                key={download.id}
                className="flex items-center gap-2 px-3 py-2"
                data-testid={`browser-panel-download-${download.id}`}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">{download.name}</p>
                  <p className="text-muted-foreground text-xs">{outcomeText(download)}</p>
                </div>
                {download.outcome === 'completed' && (
                  <Button
                    variant="outline"
                    size="xs"
                    data-testid={`browser-panel-download-save-${download.id}`}
                    render={
                      <a href={downloadUrl(sessionId, download.id)} download={download.name} />
                    }
                  >
                    Save
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}
