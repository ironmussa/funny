/**
 * Draws the browser panel's JPEG frame stream, decoding one frame at a time.
 *
 * Decoding raw JPEG bytes with `createImageBitmap` runs off the main thread
 * without building `data:` URLs or base64 strings. Only one frame waits while
 * a decode runs (a newer frame replaces it), and each bitmap is closed once
 * drawn so its pixels are freed immediately instead of waiting for GC.
 */

/** What the decoder draws: an `ImageBitmap`, or a test double. */
export interface DecodedFrame {
  close(): void;
}

export interface FrameDecoderOptions<F extends DecodedFrame, I = string> {
  decode: (input: I) => Promise<F>;
  draw: (frame: F) => void;
  onStarted?: () => void;
  onCompleted?: () => void;
  onFailed?: () => void;
  /** A waiting frame was replaced by a newer one before it was decoded. */
  onSkipped?: () => void;
}

export interface FrameDecoder<I = string> {
  push(input: I): void;
  /** Drop the waiting frame and close whatever is decoded after this. */
  dispose(): void;
}

export function createFrameDecoder<F extends DecodedFrame, I = string>(
  opts: FrameDecoderOptions<F, I>,
): FrameDecoder<I> {
  let decoding = false;
  let waiting: I | null = null;
  let disposed = false;

  const run = (input: I) => {
    decoding = true;
    opts.onStarted?.();
    opts.decode(input).then(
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
    const input = waiting;
    waiting = null;
    if (input !== null) run(input);
  };

  return {
    push(input) {
      if (disposed) return;
      if (!decoding) {
        run(input);
        return;
      }
      if (waiting !== null) opts.onSkipped?.();
      waiting = input;
    },
    dispose() {
      disposed = true;
      waiting = null;
    },
  };
}

/** Decode raw JPEG bytes directly to a bitmap without base64 conversion. */
function decodeJpegBytes(bytes: Uint8Array): Promise<ImageBitmap> {
  // BlobPart requires an ArrayBuffer-backed view (never a SharedArrayBuffer).
  const view =
    bytes.buffer instanceof ArrayBuffer
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : new Uint8Array(bytes);
  return createImageBitmap(new Blob([view], { type: 'image/jpeg' }));
}

/** Decode a base64 JPEG to a bitmap without building a `data:` URL. */
export function decodeJpegBase64(base64: string): Promise<ImageBitmap> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
}

/** Decode either raw JPEG bytes or a legacy base64 JPEG string to a bitmap. */
export function decodeJpegFrame(frame: Uint8Array | string): Promise<ImageBitmap> {
  return frame instanceof Uint8Array ? decodeJpegBytes(frame) : decodeJpegBase64(frame);
}
