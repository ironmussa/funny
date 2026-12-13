/**
 * Clipboard copy and download helpers for expanded image viewers.
 *
 * `ClipboardItem` only accepts `image/png` reliably across Chromium and
 * Electron, so non-PNG images (JPEG, WebP, SVG, etc.) are rasterized onto an
 * offscreen canvas before writing to the clipboard.
 */

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load image'));
    img.src = src;
  });
}

async function blobToPng(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await loadImageElement(objectUrl);
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(img, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (png) => (png ? resolve(png) : reject(new Error('Failed to encode PNG'))),
        'image/png',
      );
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function fetchImageAsPng(src: string): Promise<Blob> {
  const response = await fetch(src);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const blob = await response.blob();
  return blobToPng(blob);
}

/**
 * Copy an image (data URL, blob URL, `/api/files/raw`, or CORS-accessible URL)
 * to the system clipboard as PNG. Returns `true` on success.
 */
export async function copyImageToClipboard(src: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.write || !window.ClipboardItem) {
    return false;
  }
  try {
    const pngBlob = await fetchImageAsPng(src);
    await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': pngBlob })]);
    return true;
  } catch {
    return false;
  }
}

function defaultDownloadName(src: string, fileName?: string): string {
  if (fileName?.trim()) return fileName.trim();
  const clean = src.split(/[?#]/)[0] ?? '';
  const last = clean.slice(clean.lastIndexOf('/') + 1);
  if (last && !last.startsWith('data:') && last.includes('.')) return last;
  return 'image.png';
}

/**
 * Trigger a browser download for an image URL (data, blob, same-origin, or remote).
 */
export async function downloadImage(src: string, fileName?: string): Promise<void> {
  const name = defaultDownloadName(src, fileName);
  const triggerLink = (href: string) => {
    const a = document.createElement('a');
    a.href = href;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  if (src.startsWith('data:') || src.startsWith('blob:')) {
    triggerLink(src);
    return;
  }

  try {
    const response = await fetch(src);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    triggerLink(objectUrl);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  } catch {
    triggerLink(src);
  }
}
