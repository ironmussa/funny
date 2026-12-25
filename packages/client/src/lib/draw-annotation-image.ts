/**
 * The picture a draw annotation is sent as: the page it was drawn on with its strokes on top.
 * Points are fractions of the overlay the user drew on, so they fit any size of the page.
 */
import { browserSessionClient } from '@/lib/browser-session-client';
import type { Annotation, DrawPage, DrawStroke } from '@/stores/browser-panel-store';

type DrawAnnotation = Extract<Annotation, { kind: 'draw' }>;

const WHOLE_OVERLAY: DrawPage['box'] = { x: 0, y: 0, w: 1, h: 1 };
/** Width of a drawing sent without its page (the capture failed). */
const BLANK_WIDTH = 1280;

/** Where a picture of `picture` aspect sits in a box of `overlay` aspect, as `object-contain` puts it. */
export function containBox(overlay: number, picture: number): DrawPage['box'] {
  if (picture < overlay) {
    const w = picture / overlay;
    return { x: (1 - w) / 2, y: 0, w, h: 1 };
  }
  const h = overlay / picture;
  return { x: 0, y: (1 - h) / 2, w: 1, h };
}

/**
 * The page under the drawing. A native tab is hidden while a tool is on, and its still picture is
 * what the user draws on; a streamed page is captured whole, or taken from the last frame.
 */
export async function captureDrawPage(
  surface: HTMLElement,
  sessionId: string | null,
  overlayAspect: number,
  letterboxed: boolean,
): Promise<DrawPage | null> {
  const still = surface.querySelector('img');
  if (still?.naturalWidth) {
    const box = letterboxed
      ? containBox(overlayAspect, still.naturalWidth / still.naturalHeight)
      : WHOLE_OVERLAY;
    return { src: still.src, box };
  }
  const frame = surface.querySelector('canvas');
  // Read now: the page may have changed by the time a failed capture answers.
  const lastFrame = frame?.width ? frame.toDataURL('image/jpeg', 0.9) : null;
  const shot = sessionId
    ? await browserSessionClient.screenshot(sessionId).catch(() => null)
    : null;
  const src = shot ? `data:image/png;base64,${shot}` : lastFrame;
  return src ? { src, box: WHOLE_OVERLAY } : null;
}

/** A stroke's points in the picture's pixels. */
export function strokeInPicture(
  stroke: DrawStroke,
  box: DrawPage['box'],
  width: number,
  height: number,
): { x: number; y: number }[] {
  return stroke.points.map((p) => ({
    x: ((p.x - box.x) / box.w) * width,
    y: ((p.y - box.y) / box.h) * height,
  }));
}

async function loadPicture(src: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}

/** The annotation's picture as a data URL; without its page, the strokes alone. */
export async function renderDrawing(annotation: DrawAnnotation): Promise<string> {
  const { page, strokes, aspect } = annotation;
  const picture = page ? await loadPicture(page.src) : null;
  const canvas = document.createElement('canvas');
  canvas.width = picture?.naturalWidth ?? BLANK_WIDTH;
  canvas.height = picture?.naturalHeight ?? Math.round(BLANK_WIDTH / aspect);
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  if (picture) ctx.drawImage(picture, 0, 0);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // As thick for the reader as it was on the panel, whatever the picture's size.
  ctx.lineWidth = Math.max(3, canvas.width / 300);
  for (const stroke of strokes) {
    ctx.strokeStyle = stroke.color;
    ctx.beginPath();
    for (const p of strokeInPicture(
      stroke,
      page?.box ?? WHOLE_OVERLAY,
      canvas.width,
      canvas.height,
    )) {
      ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
  }
  return picture ? canvas.toDataURL('image/jpeg', 0.85) : canvas.toDataURL('image/png');
}
