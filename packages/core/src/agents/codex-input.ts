/**
 * A prompt as `turn/start` input: its text, and its images written to a
 * temporary directory as `localImage` items (the caller removes the
 * directories in `cleanupDirs` once the turn ends).
 */
import { randomUUID } from 'crypto';
import { mkdtemp, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import type { JsonValue } from '@funny/shared/json';

export async function buildCodexInput(
  prompt: string,
  images: unknown[] | undefined,
  cleanupDirs: string[],
): Promise<JsonValue[]> {
  const localImages = await imagesToLocalFiles(images, cleanupDirs);
  return [
    { type: 'text', text: prompt, text_elements: [] },
    ...localImages.map((path) => ({ type: 'localImage', path })),
  ];
}

/** The fields `imagesToLocalFiles` reads from a prompt image, all unchecked. */
interface PromptImageAttachment {
  source?: { data?: unknown; media_type?: unknown };
  data?: unknown;
  mimeType?: unknown;
  media_type?: unknown;
}

async function imagesToLocalFiles(
  images: unknown[] | undefined,
  cleanupDirs: string[],
): Promise<string[]> {
  if (!Array.isArray(images) || images.length === 0) return [];
  const paths: string[] = [];
  let dir: string | null = null;
  for (const image of images) {
    // SAFETY: prompt images are unvalidated attachments, either Claude blocks
    // (`{ source: { data, media_type } }`) or ACP-style (`{ data, mimeType }`). Every field is
    // read optionally as `unknown`, and the `typeof` check below skips an entry without a string
    // `data` and media type.
    const attachment = image as PromptImageAttachment | null | undefined;
    const src = attachment?.source;
    const data = src?.data ?? attachment?.data;
    const mediaType = src?.media_type ?? attachment?.mimeType ?? attachment?.media_type;
    if (!isString(data) || !isString(mediaType)) continue;
    dir ??= await mkdtemp(join(tmpdir(), 'funny-codex-images-'));
    const ext = extensionForMime(mediaType);
    const file = join(dir, `${randomUUID()}${ext}`);
    await writeFile(file, Buffer.from(data, 'base64'));
    paths.push(file);
  }
  if (dir) cleanupDirs.push(dir);
  return paths;
}

function extensionForMime(mime: string): string {
  if (mime === 'image/jpeg') return '.jpg';
  if (mime === 'image/webp') return '.webp';
  if (mime === 'image/gif') return '.gif';
  return '.png';
}

function isString<T>(value: T): value is T & string {
  return typeof value === 'string';
}
