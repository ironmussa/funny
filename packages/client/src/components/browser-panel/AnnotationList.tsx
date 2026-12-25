import { MapPin, Pencil, SquareDashed, Trash2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useBrowserPanelStore, type Annotation } from '@/stores/browser-panel-store';

const NOTE_SNIPPET_MAX = 60;

function summarize(a: Annotation): string {
  switch (a.kind) {
    case 'pin':
      return `(${a.x}, ${a.y})`;
    case 'region':
      return `(${a.x}, ${a.y}, ${a.w}×${a.h})`;
    case 'draw':
      return 'drawing';
  }
}

function kindIcon(kind: Annotation['kind']) {
  switch (kind) {
    case 'pin':
      return MapPin;
    case 'region':
      return SquareDashed;
    case 'draw':
      return Pencil;
  }
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

export function AnnotationList() {
  const annotations = useBrowserPanelStore((s) => s.annotations);
  const removeAnnotation = useBrowserPanelStore((s) => s.removeAnnotation);

  if (annotations.length === 0) {
    return (
      <EmptyState
        testId="browser-panel-annotation-list-empty"
        title="No annotations yet. Pick a tool and start marking up the page."
      />
    );
  }

  return (
    <ScrollArea className="h-full">
      <ul
        data-testid="browser-panel-annotation-list"
        className="divide-border flex flex-col divide-y text-xs"
      >
        {annotations.map((a, i) => {
          const KindIcon = kindIcon(a.kind);
          const snippet = truncate(a.note.trim(), NOTE_SNIPPET_MAX);
          return (
            <li
              key={a.id}
              className="flex items-center gap-2 px-3 py-1"
              data-testid={`browser-panel-annotation-${i + 1}`}
            >
              <span
                aria-hidden="true"
                className="bg-muted text-foreground text-2xs inline-flex size-5 shrink-0 items-center justify-center rounded-full font-semibold"
              >
                {i + 1}
              </span>
              <KindIcon className="text-muted-foreground size-3.5 shrink-0" aria-label={a.kind} />
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="text-muted-foreground shrink-0">{summarize(a)}</span>
                {snippet && <span className="truncate">{snippet}</span>}
              </div>
              <Button
                variant="muted-destructive"
                size="icon-2xs"
                tabIndex={-1}
                data-testid={`browser-panel-annotation-remove-${a.id}`}
                aria-label={`Remove annotation ${i + 1}`}
                onClick={() => removeAnnotation(a.id)}
                className="shrink-0"
              >
                <Trash2 />
              </Button>
            </li>
          );
        })}
      </ul>
    </ScrollArea>
  );
}
