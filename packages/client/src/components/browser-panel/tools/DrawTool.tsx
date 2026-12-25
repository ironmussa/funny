import { useState, type RefObject } from 'react';

import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useResettableState } from '@/hooks/use-resettable-state';
import { createClientLogger } from '@/lib/client-logger';
import { captureDrawPage } from '@/lib/draw-annotation-image';
import { cn } from '@/lib/utils';
import {
  DRAW_COLORS,
  useBrowserPanelStore,
  type Annotation,
  type DrawPoint,
  type DrawStroke,
} from '@/stores/browser-panel-store';

const log = createClientLogger('browser-panel');

interface DrawToolProps {
  /** What shows the page: the streamed canvas, or a native tab's still picture. */
  pageRef: RefObject<HTMLDivElement | null>;
  isActive: boolean;
}

type DrawAnnotation = Extract<Annotation, { kind: 'draw' }>;

const STROKE_WIDTH = 3;

function strokePath(points: DrawPoint[]): string {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join('');
}

/** The top left corner of a drawing, where its number goes. */
function drawingCorner(strokes: DrawStroke[]): DrawPoint {
  const points = strokes.flatMap((s) => s.points);
  return {
    x: points.reduce((min, p) => Math.min(min, p.x), 1),
    y: points.reduce((min, p) => Math.min(min, p.y), 1),
  };
}

function stopPropagation(e: React.SyntheticEvent): void {
  e.stopPropagation();
}

/**
 * Draw tool. Each drawing is one annotation with its own note: strokes join the drawing being
 * edited until it is saved, and the next stroke starts another. Strokes are kept as fractions of
 * the overlay, so they follow the page when the panel is resized or zoomed. `SendDialog` draws
 * them over the page, captured when the drawing starts.
 */
export function DrawTool({ pageRef, isActive }: DrawToolProps) {
  const drawColor = useBrowserPanelStore((s) => s.drawColor);
  const setDrawColor = useBrowserPanelStore((s) => s.setDrawColor);
  const setTool = useBrowserPanelStore((s) => s.setTool);
  const removeAnnotation = useBrowserPanelStore((s) => s.removeAnnotation);
  const updateAnnotationNote = useBrowserPanelStore((s) => s.updateAnnotationNote);
  const annotations = useBrowserPanelStore((s) => s.annotations);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [stroke, setStroke] = useState<DrawStroke | null>(null);

  // Another tool ends the drawing: the page may be another one when the user comes back.
  if (!isActive && editingId !== null) setEditingId(null);

  const drawings = annotations
    .map((a, i) => ({ a, index: i + 1 }))
    .filter((entry): entry is { a: DrawAnnotation; index: number } => entry.a.kind === 'draw');
  const editing = drawings.find(({ a }) => a.id === editingId)?.a ?? null;

  const pointAt = (e: React.PointerEvent<HTMLDivElement>): DrawPoint => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) / (rect.width || 1),
      y: (e.clientY - rect.top) / (rect.height || 1),
    };
  };

  const startDrawing = (first: DrawStroke, surface: HTMLElement) => {
    const rect = surface.getBoundingClientRect();
    const aspect = rect.width / rect.height || 1;
    const { addAnnotation, updateDrawPage, sessionId, nativeDevice } =
      useBrowserPanelStore.getState();
    const id = addAnnotation({
      kind: 'draw',
      strokes: [first],
      aspect,
      dataUrl: '',
      color: first.color,
      note: '',
    });
    setEditingId(id);
    if (!pageRef.current) return;
    captureDrawPage(pageRef.current, sessionId, aspect, nativeDevice !== null)
      .then((page) => {
        if (page) updateDrawPage(id, page);
      })
      .catch((err) => {
        log.warn('page capture for a drawing failed', { error: String(err) });
      });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setStroke({ color: drawColor, points: [pointAt(e)] });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!stroke) return;
    const point = pointAt(e);
    setStroke((s) => s && { ...s, points: [...s.points, point] });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!stroke) return;
    setStroke(null);
    // The last moves may not have rendered yet: the end point closes the stroke anyway.
    const end = pointAt(e);
    const done = { ...stroke, points: [...stroke.points, end] };
    // A click without a move draws nothing.
    const [start] = done.points;
    if (done.points.every((p) => p.x === start.x && p.y === start.y)) return;
    if (editing) useBrowserPanelStore.getState().addDrawStroke(editing.id, done);
    else startDrawing(done, e.currentTarget);
  };

  return (
    <>
      <svg
        data-testid="browser-panel-drawings"
        aria-hidden="true"
        viewBox="0 0 1 1"
        preserveAspectRatio="none"
        className="pointer-events-none absolute inset-0 h-full w-full"
      >
        {[...drawings.flatMap(({ a }) => a.strokes), ...(stroke ? [stroke] : [])].map((s, i) => (
          <path
            key={i}
            d={strokePath(s.points)}
            stroke={s.color}
            strokeWidth={STROKE_WIDTH}
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            fill="none"
          />
        ))}
      </svg>

      {isActive && (
        <div
          data-testid="browser-panel-draw-canvas"
          className="absolute inset-0 cursor-crosshair touch-none"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        />
      )}

      {drawings.map(({ a, index }) => {
        const corner = drawingCorner(a.strokes);
        return (
          <button
            key={a.id}
            type="button"
            data-testid={`browser-panel-drawing-${index}`}
            aria-label={`Edit drawing ${index}`}
            className={cn(
              'border-background bg-primary text-primary-foreground absolute top-[var(--drawing-marker-top)] left-[var(--drawing-marker-left)] flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 text-xs font-semibold shadow-md transition-transform hover:scale-110',
              // A stroke may cross the number of another drawing.
              stroke && 'pointer-events-none',
            )}
            style={{
              '--drawing-marker-left': `${corner.x * 100}%`,
              '--drawing-marker-top': `${corner.y * 100}%`,
            }}
            // The page under the number must not get the click.
            onMouseDown={stopPropagation}
            onMouseUp={stopPropagation}
            onClick={(e) => {
              e.stopPropagation();
              setTool('draw');
              setEditingId(a.id);
            }}
          >
            {index}
          </button>
        );
      })}

      {isActive && (
        <DrawToolbar
          drawColor={drawColor}
          setDrawColor={setDrawColor}
          drawing={editing}
          onClear={() => {
            if (editing) removeAnnotation(editing.id);
            setEditingId(null);
          }}
          onDone={() => setEditingId(null)}
          updateAnnotationNote={updateAnnotationNote}
        />
      )}
    </>
  );
}

function DrawToolbar({
  drawColor,
  setDrawColor,
  drawing,
  onClear,
  onDone,
  updateAnnotationNote,
}: {
  drawColor: string;
  setDrawColor: (c: string) => void;
  /** The drawing being edited; none before the first stroke of a new one. */
  drawing: DrawAnnotation | null;
  onClear: () => void;
  onDone: () => void;
  updateAnnotationNote: (id: string, note: string) => void;
}) {
  const [localNote, setLocalNote] = useResettableState(drawing?.note ?? '', [
    drawing?.id,
    drawing?.note,
  ]);
  const saveNote = () => {
    if (drawing) updateAnnotationNote(drawing.id, localNote);
  };
  // Ends this drawing: the next stroke starts another, with its own note.
  const handleSave = () => {
    saveNote();
    onDone();
  };

  return (
    <div
      data-testid="browser-panel-draw-toolbar"
      className="border-border bg-card/95 absolute bottom-2 left-1/2 z-10 flex max-w-[90%] -translate-x-1/2 flex-col gap-2 rounded-md border p-2 shadow-md backdrop-blur-sm"
    >
      <div className="flex items-center gap-2">
        {DRAW_COLORS.map((color) => {
          const active = color === drawColor;
          return (
            <button
              key={color}
              type="button"
              data-testid={`browser-panel-draw-swatch-${color.slice(1)}`}
              aria-label={`Color ${color}`}
              aria-pressed={active}
              onClick={() => setDrawColor(color)}
              className={cn(
                'size-5 rounded-full border-2 bg-[color:var(--draw-swatch-color)] transition-transform',
                active ? 'scale-110 border-foreground' : 'border-border hover:scale-105',
              )}
              style={{ '--draw-swatch-color': color }}
            />
          );
        })}
        <Button
          variant="outline"
          size="xs"
          disabled={!drawing}
          data-testid="browser-panel-draw-clear"
          onClick={onClear}
        >
          Clear
        </Button>
      </div>
      {/* Only with something to write about: the box covers part of the page. */}
      {drawing && (
        <>
          <Textarea
            rows={2}
            placeholder="Add a note about what you drew"
            value={localNote}
            onChange={(e) => setLocalNote(e.target.value)}
            onBlur={saveNote}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                handleSave();
              }
            }}
            size="xs"
            data-testid="browser-panel-draw-note"
          />
          <div className="flex justify-end">
            <Button size="xs" onClick={handleSave} data-testid="browser-panel-draw-save">
              Save
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
