/**
 * Links to a funny thread written in a message (issue #595): the thread a URL
 * opens, so the message can show it as a chip instead of a plain URL.
 */
import { gridThreadOf } from '@/lib/grid-url';
import { stripOrgPrefix } from '@/lib/url';

const THREAD_ID = /^[\w-]+$/;

/** The thread routes with the id in the path (no org prefix). */
const THREAD_PATHS = [
  /^\/projects\/[^/]+\/threads\/([\w-]+)\/?$/,
  /^\/scratch\/(?!new\/?$)([\w-]+)\/?$/,
];

function currentOrigin(): string | null {
  return typeof window === 'undefined' ? null : window.location.origin;
}

/** The thread id a path of the app names, or null. `pathname` has no org prefix. */
function threadIdOfAppPath(pathname: string, search: string): string | null {
  if (/^\/threads\/?$/.test(pathname)) {
    const id = gridThreadOf(search);
    return id && THREAD_ID.test(id) ? id : null;
  }
  for (const route of THREAD_PATHS) {
    const match = route.exec(pathname);
    if (match) return match[1];
  }
  return null;
}

/**
 * The thread `href` opens, when it is a thread URL of this app: on the app's
 * own host (`origin`, default the page's) or a root-relative path, in one of
 * the thread routes (`/threads?thread=<id>`, `/projects/<p>/threads/<id>`,
 * `/scratch/<id>`), with or without the org prefix. Null for any other URL.
 */
export function getMarkdownThreadLinkId(
  href: string | null | undefined,
  origin: string | null = currentOrigin(),
): string | null {
  if (!href) return null;
  const relative = href.startsWith('/') && !href.startsWith('//');
  if (!relative && !/^https?:\/\//i.test(href)) return null;
  let url: URL;
  try {
    url = new URL(href, origin ?? 'http://localhost');
  } catch {
    return null;
  }
  if (!relative && (!origin || url.origin !== origin)) return null;
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  const [, path] = stripOrgPrefix(pathname);
  return threadIdOfAppPath(path, url.search);
}
