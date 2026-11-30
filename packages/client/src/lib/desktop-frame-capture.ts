/**
 * The frame the Desktop dock shows now, as a PNG: from the video's canvas or
 * from the JPEG frame's image. Browser APIs only, so it lives outside `data/`.
 */

/** The element the live view draws on. */
export type LiveFrameElement = HTMLCanvasElement | HTMLImageElement;

function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

/** A PNG of what the element shows, or null when it has no pixels yet. */
export async function captureLiveFrame(element: LiveFrameElement | null): Promise<Blob | null> {
  if (!element) return null;
  if (element instanceof HTMLCanvasElement) {
    return element.width > 0 && element.height > 0 ? canvasToPng(element) : null;
  }
  if (!element.naturalWidth || !element.naturalHeight) return null;
  const canvas = document.createElement('canvas');
  canvas.width = element.naturalWidth;
  canvas.height = element.naturalHeight;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.drawImage(element, 0, 0);
  return canvasToPng(canvas);
}

/** Copy a PNG to the clipboard. False when this browser cannot write images to it. */
export async function copyPngToClipboard(png: Blob): Promise<boolean> {
  const ClipboardItemCtor = window.ClipboardItem;
  if (!ClipboardItemCtor || !navigator.clipboard || !('write' in navigator.clipboard)) return false;
  await navigator.clipboard.write([new ClipboardItemCtor({ 'image/png': png })]);
  return true;
}
