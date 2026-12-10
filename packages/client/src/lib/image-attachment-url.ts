/** The fields of an image attachment the URL is built from. */
type ImageLike = { source: { media_type: string; data: string } };

/**
 * One `data:` URL per attachment object. Building the template on every render
 * allocated a new copy of the whole base64 payload each time (a pasted 422 KB
 * image showed up as three 422 KB strings in a heap snapshot). The WeakMap drops
 * the URL together with the attachment.
 */
const urls = new WeakMap<ImageLike, string>();

export function imageAttachmentUrl(img: ImageLike): string {
  let url = urls.get(img);
  if (url === undefined) {
    url = `data:${img.source.media_type};base64,${img.source.data}`;
    urls.set(img, url);
  }
  return url;
}

/** A short React key for an attachment: never the base64 payload itself. */
export function imageAttachmentKey(img: ImageLike, index: number): string {
  const data = img.source.data;
  return `${index}-${img.source.media_type}-${data.length}-${data.slice(-16)}`;
}

export function toLightboxImages(images: readonly ImageLike[]) {
  return images.map((img, idx) => ({
    src: imageAttachmentUrl(img),
    alt: `Attachment ${idx + 1}`,
  }));
}
