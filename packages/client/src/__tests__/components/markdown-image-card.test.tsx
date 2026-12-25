import { afterEach, describe, expect, test } from 'bun:test';

import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { createElement } from 'react';

import { MarkdownImageCard } from '@/components/MarkdownImageCard';
import { useMediaPreviewStore } from '@/stores/media-preview-store';

import { expectInstance } from '../helpers/builders-components';

afterEach(() => {
  cleanup();
  useMediaPreviewStore.getState().close();
});

const noErrorFallback = () => false;

function renderCard(src: string, originalSrc = src) {
  return render(
    createElement(MarkdownImageCard, { src, originalSrc, onMediaError: noErrorFallback }),
  );
}

describe('MarkdownImageCard', () => {
  test('shows a filename header derived from a local path', () => {
    renderCard('/api/files/raw?path=%2Fa%2Fshot.png', '/a/shot.png');
    expect(screen.getByTestId('markdown-image-name').textContent).toBe('shot.png');
  });

  test('derives the filename from a web URL, dropping the query string', () => {
    renderCard('https://x.test/a/b/pic.webp?v=2');
    expect(screen.getByTestId('markdown-image-name').textContent).toBe('pic.webp');
  });

  test('zoom in raises the percentage and 1:1 resets it to fit', () => {
    renderCard('https://x.test/y.png');
    expect(screen.getByTestId('markdown-image-zoom').textContent).toBe('100%');
    fireEvent.click(screen.getByTestId('markdown-image-zoom-in'));
    expect(screen.getByTestId('markdown-image-zoom').textContent).toBe('120%');
    fireEvent.click(screen.getByTestId('markdown-image-zoom-reset'));
    expect(screen.getByTestId('markdown-image-zoom').textContent).toBe('100%');
  });

  test('clicking the image opens the thread image lightbox', () => {
    renderCard('https://x.test/y.png');
    fireEvent.click(screen.getByTestId('markdown-image'));
    expect(screen.getByTestId('image-lightbox')).toBeInTheDocument();
    expect(expectInstance(screen.getByTestId('lightbox-image'), HTMLImageElement).src).toBe(
      'https://x.test/y.png',
    );
    expect(useMediaPreviewStore.getState().isOpen).toBe(false);
  });

  test('Expand opens the thread image lightbox with the rendered src', () => {
    renderCard('https://x.test/y.png');
    fireEvent.click(screen.getByTestId('markdown-image-expand'));
    expect(screen.getByTestId('image-lightbox')).toBeInTheDocument();
    expect(expectInstance(screen.getByTestId('lightbox-image'), HTMLImageElement).src).toBe(
      'https://x.test/y.png',
    );
    expect(useMediaPreviewStore.getState().isOpen).toBe(false);
  });

  // happy-dom does not retarget the click of a captured press, as a browser does,
  // so this checks the cause: a press on the toolbar must not reach the pan surface.
  test('zoomed in, a press on the toolbar does not start a pan', () => {
    renderCard('https://x.test/y.png');
    fireEvent.click(screen.getByTestId('markdown-image-zoom-in'));
    const original = Element.prototype.setPointerCapture;
    let captures = 0;
    Element.prototype.setPointerCapture = () => {
      captures += 1;
    };
    try {
      fireEvent.pointerDown(screen.getByTestId('markdown-image-expand'), { button: 0 });
      expect(captures).toBe(0);
      fireEvent.pointerDown(screen.getByTestId('markdown-image'), { button: 0 });
      expect(captures).toBe(1);
    } finally {
      Element.prototype.setPointerCapture = original;
    }
  });
});
