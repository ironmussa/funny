import { Send } from 'lucide-react';
import { useMemo, useState } from 'react';

import { showThreadInGrid } from '@/components/live-columns/grid-thread-opener';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { useProjects } from '@/data/projects/hooks';
import { useResettableState } from '@/hooks/use-resettable-state';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { threadsApi } from '@/lib/api/threads';
import {
  annotationsToMarkdown,
  annotationsToTitle,
  extractImageAttachments,
} from '@/lib/browser-panel-markdown';
import { createClientLogger } from '@/lib/client-logger';
import { renderDrawing } from '@/lib/draw-annotation-image';
import { metric, startSpan } from '@/lib/telemetry';
import { whilePending } from '@/lib/while-pending';
import { useBrowserPanelStore, type Annotation } from '@/stores/browser-panel-store';
import { useProjectStore } from '@/stores/project-store';

const log = createClientLogger('browser-panel');

// TODO: dedupe with NewThreadDialog once that component exists / is extracted.
// Right now the compose flow uses NewThreadInput + usePromptInputState which is
// too entangled with the active-thread context to drop into this dialog; for
// v1 we keep a tiny local model list.
const MODEL_OPTIONS = [
  { value: 'sonnet', label: 'Sonnet (recommended)' },
  { value: 'opus', label: 'Opus' },
  { value: 'haiku', label: 'Haiku' },
] as const;

/** Images one message takes (the runner's limit on a new thread). */
const MAX_DRAWINGS = 10;

/** A drawing with the picture it is sent as; one that fails to render goes with its note alone. */
async function withPicture(annotation: Annotation): Promise<Annotation> {
  if (annotation.kind !== 'draw') return annotation;
  try {
    return { ...annotation, dataUrl: await renderDrawing(annotation) };
  } catch (err) {
    log.warn('drawing render failed', { error: err instanceof Error ? err.message : String(err) });
    return annotation;
  }
}

export function BrowserPanelFooter() {
  const loadedUrl = useBrowserPanelStore((s) => s.loadedUrl);
  const annotations = useBrowserPanelStore((s) => s.annotations);
  const [open, setOpen] = useState(false);

  const canSend = !!loadedUrl && annotations.length > 0;

  return (
    <>
      <Button
        data-testid="browser-panel-send"
        size="xs"
        disabled={!canSend}
        onClick={() => setOpen(true)}
        gap="snug"
      >
        <Send />
        Send
      </Button>
      <SendDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

function SendDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const projects = useProjects();
  const selectedProjectId = useProjectStore((s) => s.selectedProjectId);
  const persistedModel = useBrowserPanelStore((s) => s.defaultModel);
  const setDefaultModel = useBrowserPanelStore((s) => s.setDefaultModel);
  const recordSent = useBrowserPanelStore((s) => s.recordSent);
  const closePanel = useBrowserPanelStore((s) => s.closePanel);
  const navigate = useStableNavigate();

  // Project is now derived from the route — the panel is per-project (its
  // entry button lives in `ProjectHeader`), so the user implicitly Sends to
  // the project they're currently in. No selector.
  const projectId = selectedProjectId ?? '';
  const activeProject = useMemo(
    () => projects.find((p) => p.id === projectId) ?? null,
    [projects, projectId],
  );

  const [model, setModel] = useResettableState<string>(persistedModel, [open, persistedModel]);
  const [sending, setSending] = useState(false);

  const noProject = !projectId || !activeProject;

  const handleConfirm = async () => {
    const url = useBrowserPanelStore.getState().loadedUrl;
    if (!url || sending || noProject) return;

    const { annotations: marks } = useBrowserPanelStore.getState();
    if (marks.filter((a) => a.kind === 'draw').length > MAX_DRAWINGS) {
      toast.error(`A thread takes up to ${MAX_DRAWINGS} drawings. Remove some and send again.`);
      return;
    }

    return whilePending(setSending, async () => {
      const annotations = await Promise.all(marks.map(withPicture));
      const prompt = annotationsToMarkdown(url, annotations);
      const title = annotationsToTitle(url);
      const images = extractImageAttachments(annotations);
      const annotationCount = annotations.length;

      const span = startSpan('browser_panel.create_thread', {
        attributes: { annotation_count: annotationCount },
      });

      try {
        const result = await threadsApi.createThread({
          projectId,
          title,
          mode: 'local',
          model,
          prompt,
          images: images.length > 0 ? images : undefined,
        });

        if (result.isErr()) {
          log.error('createThread failed', {
            type: result.error.type,
            message: result.error.message,
          });
          toast.error(result.error.message);
          span.end('ERROR', result.error.message);
          setSending(false);
          return;
        }

        metric('browser_panel.sent', 1, {
          unit: '1',
          type: 'sum',
          attributes: { annotation_count: String(annotationCount) },
        });
        span.end('OK');

        const newId = result.value.id;
        // Remember the user's last model choice so it becomes the default next time.
        setDefaultModel(model);
        recordSent({
          threadId: newId,
          title,
          projectId,
          annotationCount,
          sentAt: Date.now(),
        });
        useBrowserPanelStore.getState().reset();
        closePanel();
        onOpenChange(false);
        showThreadInGrid(newId, navigate);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log.error('createThread threw', { error: message });
        toast.error(message);
        span.end('ERROR', message);
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="browser-panel-send-dialog">
        <DialogHeader>
          <DialogTitle>Send annotations to a new thread</DialogTitle>
          <DialogDescription>
            A new thread will be created with your URL and annotations as the first message.
          </DialogDescription>
        </DialogHeader>

        {noProject ? (
          <div
            className="text-muted-foreground text-sm"
            data-testid="browser-panel-send-no-project"
          >
            Open the panel from inside a project to send annotations.
          </div>
        ) : (
          <div className="flex flex-col gap-4 py-2">
            <FieldRow label="Project">
              <div
                data-testid="browser-panel-send-project"
                className="border-border bg-muted/30 text-foreground rounded-md border px-3 py-1.5 text-sm"
              >
                {activeProject.name}
              </div>
            </FieldRow>

            <FieldRow label="Mode">
              <Select value="local" disabled>
                <SelectTrigger aria-label="Mode" data-testid="browser-panel-send-mode">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="local">Local</SelectItem>
                </SelectContent>
              </Select>
            </FieldRow>

            <FieldRow label="Model">
              <Select value={model} onValueChange={setModel}>
                <SelectTrigger aria-label="Model" data-testid="browser-panel-send-model">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MODEL_OPTIONS.map((m) => (
                    <SelectItem key={m.value} value={m.value}>
                      {m.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FieldRow>
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            data-testid="browser-panel-send-confirm"
            onClick={handleConfirm}
            disabled={noProject || sending}
          >
            {sending ? 'Sending…' : 'Send'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FieldRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[80px_1fr] items-center gap-3">
      <span className="text-muted-foreground text-sm">{label}</span>
      <div>{children}</div>
    </div>
  );
}
