import { afterEach, describe, expect, test } from 'bun:test';

import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { createElement } from 'react';

import { ImageLightbox } from '@/components/ImageLightbox';
import { MediaPreviewDialog } from '@/components/MediaPreviewDialog';

import { expectInstance } from '../helpers/builders-components';

afterEach(cleanup);

function renderDialog(filePath: string) {
  return render(
    createElement(MediaPreviewDialog, { open: true, onOpenChange: () => {}, filePath }),
  );
}

function previewImg() {
  return expectInstance(
    screen.getByTestId('media-preview-image').querySelector('img'),
    HTMLImageElement,
  );
}

describe('MediaPreviewDialog src resolution', () => {
  test('routes a local image path through /api/files/raw', () => {
    renderDialog('/abs/shot.png');
    const url = new URL(previewImg().src);
    expect(url.pathname).toBe('/api/files/raw');
    expect(url.searchParams.get('path')).toBe('/abs/shot.png');
  });

  test('passes an external web image URL through untouched (zoom/pan on a remote image)', () => {
    renderDialog('https://x.com/a.webp');
    expect(previewImg().src).toBe('https://x.com/a.webp');
  });
});

describe('MediaPreviewDialog image toolbar (header, Mermaid-style)', () => {
  test('renders copy, download, zoom, and fullscreen controls in the header', () => {
    renderDialog('/abs/shot.png');
    expect(screen.getByTestId('media-preview-copy-image')).toBeTruthy();
    expect(screen.getByTestId('media-preview-download')).toBeTruthy();
    expect(screen.getByTestId('media-preview-zoom').textContent).toBe('100%');
    fireEvent.click(screen.getByTestId('media-preview-zoom-in'));
    expect(screen.getByTestId('media-preview-zoom').textContent).toBe('120%');
    fireEvent.click(screen.getByTestId('media-preview-zoom-reset'));
    expect(screen.getByTestId('media-preview-zoom').textContent).toBe('100%');
    expect(screen.getByTestId('media-preview-fullscreen')).toBeTruthy();
  });

  // A title that is not the header's direct child put the X in the dialog's corner.
  test('the close button is in the header row, with no box behind it', () => {
    renderDialog('/abs/shot.png');
    const close = screen.getByTestId('dialog-close');
    expect(close).toHaveClass('relative', 'touch-target');
    expect(close).not.toHaveClass('absolute');
    expect(close.className).not.toMatch(/(^| )(data-open:)?bg-/);
  });

  test('ImageLightbox uses the same Mermaid-style header toolbar and gallery navigation', () => {
    render(
      createElement(ImageLightbox, {
        open: true,
        onClose: () => {},
        images: [
          { src: 'https://x.com/one.png', alt: 'one.png' },
          { src: 'https://x.com/two.png', alt: 'two.png' },
        ],
      }),
    );
    expect(screen.getByTestId('lightbox-copy-image')).toBeTruthy();
    expect(screen.getByTestId('lightbox-download')).toBeTruthy();
    expect(screen.getByTestId('lightbox-zoom').textContent).toBe('100%');
    fireEvent.click(screen.getByTestId('lightbox-zoom-in'));
    expect(screen.getByTestId('lightbox-zoom').textContent).toBe('120%');
    fireEvent.click(screen.getByTestId('lightbox-next'));
    expect(screen.getByTestId('lightbox-zoom').textContent).toBe('100%');
    expect(expectInstance(screen.getByTestId('lightbox-image'), HTMLImageElement).src).toBe(
      'https://x.com/two.png',
    );
  });

  // A press on the pan surface captures the pointer once zoomed in, and the
  // browser then never clicks the button under it.
  test('the gallery buttons are outside the surface that pans the image', () => {
    render(
      createElement(ImageLightbox, {
        open: true,
        onClose: () => {},
        images: [
          { src: 'https://x.com/one.png', alt: 'one.png' },
          { src: 'https://x.com/two.png', alt: 'two.png' },
        ],
      }),
    );
    const surface = screen.getByTestId('lightbox-canvas');
    expect(surface).toContainElement(screen.getByTestId('lightbox-image'));
    expect(surface).not.toContainElement(screen.getByTestId('lightbox-prev'));
    expect(surface).not.toContainElement(screen.getByTestId('lightbox-next'));
  });

  // `100vh` centered is taller than a phone's visible screen, and the border and
  // rounded corners lay on the screen's edge: the popup looked cut on every side.
  test('fullscreen fills the visible screen, with no border or rounded corners', () => {
    renderDialog('/abs/shot.png');
    const dialog = screen.getByTestId('media-preview-dialog');
    expect(dialog).toHaveClass('rounded-lg', 'border', 'h-[85vh]');

    fireEvent.click(screen.getByTestId('media-preview-fullscreen'));
    expect(dialog).toHaveClass('inset-0', 'h-dvh', 'w-full', 'rounded-none', 'border-0');
    for (const left of ['h-screen', 'h-[85vh]', 'top-[50%]', 'translate-y-[-50%]', 'max-w-lg']) {
      expect(dialog).not.toHaveClass(left);
    }

    fireEvent.click(screen.getByTestId('media-preview-fullscreen'));
    expect(dialog).toHaveClass('rounded-lg', 'h-[85vh]');
  });

  test('a non-image (video) uses the generic preview, not the image toolbar', () => {
    renderDialog('/abs/clip.mp4');
    expect(screen.getByTestId('media-preview-video')).toBeTruthy();
    expect(screen.queryByTestId('media-preview-zoom')).toBeNull();
  });
});
