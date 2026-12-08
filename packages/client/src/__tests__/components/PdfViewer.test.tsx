import { afterEach, describe, expect, mock, test, vi } from 'bun:test';

import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const destroy = vi.fn(async () => {});
const getDocument = vi.fn((_params: unknown) => ({
  promise: Promise.resolve({ numPages: 3, getPage: () => new Promise(() => {}) }),
  destroy,
}));

mock.module('pdfjs-dist', () => ({
  getDocument,
  GlobalWorkerOptions: {},
}));

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOpts?: string | Record<string, unknown>) => {
      if (typeof fallbackOrOpts === 'string') return fallbackOrOpts;
      const opts = fallbackOrOpts ?? {};
      return String(opts.defaultValue ?? key).replace('{{count}}', String(opts.count ?? ''));
    },
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const { default: PdfViewer } = await import('@/components/PdfViewer');

describe('PdfViewer', () => {
  afterEach(() => {
    unstubAllGlobals();
    getDocument.mockClear();
    destroy.mockClear();
  });

  test('draws the PDF with pdf.js inside the app, not in a browser iframe', async () => {
    stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]))),
    );

    const { container, unmount } = render(<PdfViewer src="/api/files/raw?path=a.pdf" />);

    await waitFor(() =>
      expect(screen.getByTestId('pdf-viewer-page-count')).toHaveTextContent('3 pages'),
    );
    expect(getDocument).toHaveBeenCalledTimes(1);
    expect(getDocument.mock.calls[0][0]).toMatchObject({ enableXfa: false });
    expect(container.querySelector('iframe')).toBeNull();

    unmount();
    expect(destroy).toHaveBeenCalled();
  });

  test('shows the load error when the file cannot be fetched', async () => {
    stubGlobal(
      'fetch',
      vi.fn(async () => new Response('missing', { status: 404 })),
    );

    render(<PdfViewer src="/api/files/raw?path=missing.pdf" name="missing.pdf" />);

    await waitFor(() => expect(screen.queryByTestId('media-preview-pdf')).toBeNull());
    expect(getDocument).not.toHaveBeenCalled();
  });

  test('the full screen button puts the whole viewer in full screen', async () => {
    stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]))),
    );
    const original = HTMLElement.prototype.requestFullscreen;
    const requestFullscreen = vi.fn(async function (this: HTMLElement) {});
    HTMLElement.prototype.requestFullscreen = requestFullscreen;
    try {
      render(<PdfViewer src="/api/files/raw?path=a.pdf" />);

      fireEvent.click(screen.getByTestId('pdf-viewer-fullscreen'));

      expect(requestFullscreen).toHaveBeenCalledTimes(1);
      expect(requestFullscreen.mock.contexts[0]).toBe(screen.getByTestId('media-preview-pdf'));
    } finally {
      HTMLElement.prototype.requestFullscreen = original;
    }
  });
});
