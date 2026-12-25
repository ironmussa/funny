import type { ImageAttachment, MessageImage, QueuedMessage } from '@funny/shared';

/**
 * One `data:` URL per attachment object. Building the template on every render
 * allocated a new copy of the whole base64 payload each time (a pasted 422 KB
 * image showed up as three 422 KB strings in a heap snapshot). The WeakMap drops
 * the URL together with the attachment.
 */
const urls = new WeakMap<ImageAttachment['source'], string>();

/** What an `<img>` loads: the image's own URL, or a `data:` URL of a whole attachment. */
export function imageAttachmentUrl({ source }: MessageImage): string {
  if (source.type === 'url') return source.url;
  let url = urls.get(source);
  if (url === undefined) {
    url = `data:${source.media_type};base64,${source.data}`;
    urls.set(source, url);
  }
  return url;
}

/** A short React key for an attachment: never the base64 payload itself. */
export function imageAttachmentKey({ source }: MessageImage, index: number): string {
  if (source.type === 'url') return `${index}-${source.url}`;
  return `${index}-${source.media_type}-${source.data.length}-${source.data.slice(-16)}`;
}

/** A queued message's images for the viewer: the list has their count, the server has the images. */
export function queuedLightboxImages({ id, threadId, imageCount = 0 }: QueuedMessage) {
  const base = `/api/threads/${encodeURIComponent(threadId)}/queue/${encodeURIComponent(id)}/images`;
  return Array.from({ length: imageCount }, (_, idx) => ({
    src: `${base}/${idx}`,
    alt: `Attachment ${idx + 1}`,
  }));
}

export function toLightboxImages(images: readonly MessageImage[]) {
  return images.map((img, idx) => ({
    src: imageAttachmentUrl(img),
    alt: `Attachment ${idx + 1}`,
  }));
}
