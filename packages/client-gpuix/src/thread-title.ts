/**
 * The one-line thread title the web client shows (`ThreadTitle` in
 * `packages/client`): the leading `<referenced-files>` block and its `@path`
 * mentions removed, whitespace (newlines included) collapsed to single spaces,
 * and the first letter capitalized unless the title starts with a URL. A title
 * with only attachments shows their file names.
 */

import { parseReferencedFiles } from '@funny/shared/attachments';

const URL_LIKE_RE = /^[a-z][a-z0-9+.-]*:\/\/\S+/i;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function threadDisplayTitle(title: string | undefined, fallback: string): string {
  if (!title) return fallback;
  const { entries, body } = parseReferencedFiles(title);
  let text = body;
  if (entries.length > 0) {
    const mentions = new RegExp(
      `@(?:${entries.map((entry) => escapeRegExp(entry.path)).join('|')})\\s?`,
      'g',
    );
    text = text.replace(mentions, '');
  }
  text = text.replace(/\s+/g, ' ').trim();
  if (!text && entries.length > 0) {
    text = entries.map((entry) => entry.path.split('/').pop() || entry.path).join(', ');
  }
  if (!text) return fallback;
  return URL_LIKE_RE.test(text) ? text : text.charAt(0).toUpperCase() + text.slice(1);
}
