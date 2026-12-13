import { useCallback, useState } from 'react';

import { ExpandedImageDialogContent } from '@/components/ExpandedImageDialogContent';
import { Dialog } from '@/components/ui/dialog';

interface LightboxImage {
  src: string;
  alt: string;
}

interface ImageLightboxProps {
  images: LightboxImage[];
  initialIndex?: number;
  open: boolean;
  onClose: () => void;
}

export function ImageLightbox({ images, initialIndex = 0, open, onClose }: ImageLightboxProps) {
  const [currentIndex, setCurrentIndex] = useState(initialIndex);
  const [lastOpenKey, setLastOpenKey] = useState(open ? `${initialIndex}` : null);

  // Reset the index whenever the dialog (re-)opens or initialIndex changes.
  const openKey = open ? `${initialIndex}` : null;
  if (openKey !== lastOpenKey) {
    setLastOpenKey(openKey);
    if (open) {
      setCurrentIndex(initialIndex);
    }
  }

  const goNext = useCallback(() => {
    setCurrentIndex((i) => (i + 1) % images.length);
  }, [images.length]);

  const goPrev = useCallback(() => {
    setCurrentIndex((i) => (i - 1 + images.length) % images.length);
  }, [images.length]);

  if (!open || images.length === 0) return null;

  const current = images[currentIndex] ?? images[0];

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <ExpandedImageDialogContent
        src={current.src}
        title={current.alt || 'Image'}
        alt={current.alt}
        counterLabel={images.length > 1 ? `${currentIndex + 1} / ${images.length}` : undefined}
        onPrev={images.length > 1 ? goPrev : undefined}
        onNext={images.length > 1 ? goNext : undefined}
        resetKey={`${currentIndex}:${current.src}`}
        dialogTestId="image-lightbox"
        canvasTestId="lightbox-canvas"
        imageTestId="lightbox-image"
        testIdPrefix="lightbox"
      />
    </Dialog>
  );
}
