/**
 * Draws the browser panel's JPEG frame stream, decoding one frame at a time.
 *
 * A frame is about 450 KB of base64. Setting it on an `<img>` as a `data:` URL
 * copied that string again and decoded every frame, even the ones a newer frame
 * had already replaced. This decodes the bytes with `createImageBitmap` (off the
 * main thread), keeps at most one frame waiting while a decode runs (a newer one
 * replaces it), and closes each bitmap once drawn so its pixels are freed at once
 * instead of at the next garbage collection.
 */

/** What the decoder draws: an `ImageBitmap`, or a test double. */
export interface DecodedFrame {
  close(): void;
}

export interface FrameDecoderOptions<F extends DecodedFrame> {
  decode: (base64: string) => Promise<F>;
  draw: (frame: F) => void;
  onStarted?: () => void;
  onCompleted?: () => void;
  onFailed?: () => void;
  /** A waiting frame was replaced by a newer one before it was decoded. */
  onSkipped?: () => void;
}

export interface FrameDecoder {
  push(base64: string): void;
  /** Drop the waiting frame and close whatever is decoded after this. */
  dispose(): void;
}

export function createFrameDecoder<F extends DecodedFrame>(
  opts: FrameDecoderOptions<F>,
): FrameDecoder {
  let decoding = false;
  let waiting: string | null = null;
  let disposed = false;

  const run = (base64: string) => {
    decoding = true;
    opts.onStarted?.();
    opts.decode(base64).then(
      (frame) => {
        if (disposed) {
          frame.close();
          return;
        }
        opts.onCompleted?.();
        try {
          opts.draw(frame);
        } finally {
          frame.close();
        }
        next();
      },
      () => {
        if (disposed) return;
        opts.onFailed?.();
        next();
      },
    );
  };

  const next = () => {
    decoding = false;
    const base64 = waiting;
    waiting = null;
    if (base64 !== null) run(base64);
  };

  return {
    push(base64) {
      if (disposed) return;
      if (!decoding) {
        run(base64);
        return;
      }
      if (waiting !== null) opts.onSkipped?.();
      waiting = base64;
    },
    dispose() {
      disposed = true;
      waiting = null;
    },
  };
}

/** Decode a base64 JPEG to a bitmap without building a `data:` URL. */
export function decodeJpegBase64(base64: string): Promise<ImageBitmap> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
}
