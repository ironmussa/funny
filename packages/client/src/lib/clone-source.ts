import type { GitHubRepo } from '@funny/shared';

/** A repository the user named by hand, ready to clone. */
interface CloneSource {
  cloneUrl: string;
  /** What the user reads: `owner/repo`, with every group of a GitLab project. */
  fullName: string;
  name: string;
}

/** `owner/repo` alone means GitHub. An owner has no dots, so `gitlab.com/x` is not one. */
const GITHUB_SHORTHAND = /^[a-z\d][\w-]*\/[\w.-]+$/i;
const SCP_FORM = /^git@([^\s:/]+):(.+)$/;
/** The hosts the runner clones from (`ALLOWED_CLONE_HOSTS`), pasted without a scheme. */
const HOST_WITHOUT_SCHEME =
  /^(?:www\.)?(?:github\.com|gitlab\.com|bitbucket\.org|dev\.azure\.com)\//i;

function firstTwo(segments: string[]): string[] | null {
  return segments.length >= 2 ? segments.slice(0, 2) : null;
}

/** Groups nest, and `/-/` starts a page of the project. */
function gitlabProject(segments: string[]): string[] | null {
  const page = segments.indexOf('-');
  const project = page === -1 ? segments : segments.slice(0, page);
  return project.length >= 2 ? project : null;
}

function azureRepository(segments: string[]): string[] | null {
  const marker = segments.indexOf('_git');
  return marker >= 1 && segments.length > marker + 1 ? segments.slice(0, marker + 2) : null;
}

function azureSshRepository(segments: string[]): string[] | null {
  return segments[0] === 'v3' && segments.length >= 4 ? segments.slice(0, 4) : null;
}

/** By host, the path segments that name the repository, or null when there is none. */
const REPOSITORY_SEGMENTS = new Map([
  ['github.com', firstTwo],
  ['bitbucket.org', firstTwo],
  ['gitlab.com', gitlabProject],
  ['dev.azure.com', azureRepository],
  ['ssh.dev.azure.com', azureSshRepository],
]);

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function toUrl(text: string): URL | null {
  const scp = SCP_FORM.exec(text);
  let candidate = text;
  if (scp) candidate = `ssh://git@${scp[1]}/${scp[2]}`;
  else if (GITHUB_SHORTHAND.test(text)) candidate = `https://github.com/${text}`;
  else if (HOST_WITHOUT_SCHEME.test(text)) candidate = `https://${text}`;
  return URL.canParse(candidate) ? new URL(candidate) : null;
}

/**
 * The repository named by `owner/repo` or by a URL of a supported host: a clone
 * URL, an SSH address or any page of the repository. Null for anything else,
 * such as a search text. Credentials in the URL are dropped. GitHub is always
 * cloned over HTTPS, where funny can send the user's token; another host keeps
 * SSH, since the runner's own key may be the only way in.
 */
export function parseCloneSource(input: string): CloneSource | null {
  const text = input.trim();
  if (!text || /\s/.test(text)) return null;
  const url = toUrl(text);
  if (!url || !['https:', 'http:', 'ssh:'].includes(url.protocol)) return null;

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const segments = REPOSITORY_SEGMENTS.get(host)?.(url.pathname.split('/').filter(Boolean));
  if (!segments) return null;
  const last = (segments.at(-1) ?? '').replace(/\.git$/i, '');
  const name = decodeSegment(last);
  if (!name || name === '.' || name === '..') return null;

  const path = [...segments.slice(0, -1), last].join('/');
  const isAzure = host.endsWith('dev.azure.com');
  const overSsh = url.protocol === 'ssh:' && host !== 'github.com';
  // GitHub is only cloned from its default HTTPS port; an http port is not an https one.
  const port = host === 'github.com' || url.protocol === 'http:' || !url.port ? '' : `:${url.port}`;
  const origin = `${overSsh ? 'ssh://git@' : 'https://'}${host}${port}`;
  return {
    cloneUrl: `${origin}/${path}${isAzure ? '' : '.git'}`,
    fullName: path
      .split('/')
      .filter((segment) => !isAzure || (segment !== '_git' && segment !== 'v3'))
      .map(decodeSegment)
      .join('/'),
    name,
  };
}

function repoFromSource({ cloneUrl, fullName, name }: CloneSource): GitHubRepo {
  return {
    id: 0,
    full_name: fullName,
    name,
    description: cloneUrl,
    private: false,
    html_url: cloneUrl.replace(/\.git$/, ''),
    clone_url: cloneUrl,
    language: null,
    updated_at: '',
    stargazers_count: 0,
    default_branch: '',
    owner: { login: fullName.split('/')[0] ?? '', avatar_url: '' },
  };
}

/** The repository the user typed or pasted, as an entry of the repository list. */
export function repoFromInput(input: string): GitHubRepo | null {
  const source = parseCloneSource(input);
  return source && repoFromSource(source);
}

/** The repository the search text names, unless `listed` already shows it. */
export function unlistedRepoFromInput(input: string, listed: GitHubRepo[]): GitHubRepo | null {
  const typed = repoFromInput(input);
  const cloneUrl = typed?.clone_url.toLowerCase();
  return listed.some((repo) => repo.clone_url.toLowerCase() === cloneUrl) ? null : typed;
}

/** The repository a retried clone names, from its clone URL. */
export function repoFromCloneUrl(cloneUrl: string, name?: string): GitHubRepo {
  return (
    repoFromInput(cloneUrl) ??
    repoFromSource({ cloneUrl, fullName: name || cloneUrl, name: name || cloneUrl })
  );
}

/**
 * What to search the user's repositories for: a pasted URL never matches one
 * (and may carry credentials), so its repository name is searched instead.
 */
export function repoSearchQuery(input: string): string {
  const text = input.trim();
  if (GITHUB_SHORTHAND.test(text)) return text;
  return parseCloneSource(text)?.name ?? text;
}

/**
 * Whether git failed because the repository is missing or closed to this user.
 * Hosts answer both the same way, so the message cannot tell them apart.
 */
export function isCloneAccessError(error: string): boolean {
  // Git's first line names the destination folder, which may hold any words.
  const diagnosis = error.replace(/^Cloning into .*$/gm, '');
  return /repository not found|repository '[^']*' not found|could not read (?:username|password)|authentication failed|access denied|permission denied \(publickey|project you were looking for could not be found/i.test(
    diagnosis,
  );
}
