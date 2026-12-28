/**
 * A thread's title is stored as the user's prompt began: it can open with a
 * `<referenced-files>` block, span several lines and hold long issue URLs.
 * Nothing shows it raw. `threadDisplayTitle` is the title as plain text, for a
 * toast, a tooltip, a dialog, a chip or a notification; the web client's
 * `ThreadTitle` component draws the same parts with chips and badges.
 */
import {
  parseReferencedFiles,
  serializeReferencedFiles,
  stripEntryMentions,
} from './attachments/referenced-files.js';

/** A file or folder attached to the prompt a title comes from. */
interface ReferencedItem {
  path: string;
  type: 'file' | 'folder';
}

const LINEAR_ISSUE_URL_RE =
  /https?:\/\/linear\.app\/[^\s)]+\/issue\/([a-z][a-z0-9]+-\d+)(?:\/[^\s)]*)?/i;
const GITHUB_PULL_REQUEST_URL_RE =
  /https?:\/\/github\.com\/([^/\s)]+)\/([^/\s)]+)\/pull\/(\d+)(?:\/[^\s)]*)?/i;
const GITHUB_ISSUE_URL_RE =
  /https?:\/\/github\.com\/([^/\s)]+)\/([^/\s)]+)\/issues\/(\d+)(?:[/?#][^\s)]*)?/i;
const TRAILING_URL_PUNCTUATION_RE = /[.,;:!?)\]]+$/;

export interface LinearIssueReference {
  issueKey: string;
  url: string;
  displayTitle: string;
}

export interface GitHubPullRequestReference {
  owner: string;
  repo: string;
  prNumber: number;
  url: string;
  displayTitle: string;
}

export interface GitHubIssueReference {
  owner: string;
  repo: string;
  issueNumber: number;
  url: string;
  displayTitle: string;
}

export type ThreadTitlePart =
  | { id: string; kind: 'text'; text: string }
  | { id: string; kind: 'linearIssue'; reference: LinearIssueReference }
  | { id: string; kind: 'githubPullRequest'; reference: GitHubPullRequestReference };

type TitleReferenceMatch =
  | {
      kind: 'linearIssue';
      index: number;
      matchedUrl: string;
      reference: LinearIssueReference;
    }
  | {
      kind: 'githubPullRequest';
      index: number;
      matchedUrl: string;
      reference: GitHubPullRequestReference;
    };

/** A thread title to display, and the files attached to it. */
interface CleanThreadTitle {
  displayTitle: string;
  attachedFiles: ReferencedItem[];
}

/**
 * Strip the leading `<referenced-files>` XML block (added when files are
 * attached via the paperclip) from a thread title and surface the attached
 * file metadata so callers can render a separate attachment indicator.
 *
 * - Title with prompt text + attachments → returns the prompt text.
 * - Title with attachments but no text → returns a file-name preview.
 * - Title with a malformed/unterminated block → falls back to a sanitized
 *   single-line preview so we never render raw XML to users.
 */
export function cleanThreadTitle(title: string): CleanThreadTitle {
  const { entries, body } = parseReferencedFiles(title);
  const files: ReferencedItem[] = entries.map(({ path, type }) => ({ path, type }));
  const cleaned = stripEntryMentions(files, body).trim();
  const containsRawXml = /<referenced-files\b|<file\s+path=/i.test(cleaned);

  if (cleaned && !containsRawXml) {
    return { displayTitle: cleaned, attachedFiles: files };
  }
  if (files.length > 0) {
    const names = files.map((f) => f.path.split('/').pop() || f.path);
    return { displayTitle: names.join(', '), attachedFiles: files };
  }
  // Defensive fallback: title still looks like raw XML (e.g. truncated block
  // missing its closing tag). Strip tags and collapse whitespace so we never
  // render `<referenced-files>` in the UI. Pull out the file path attributes
  // first so we can still surface them as attachments.
  if (containsRawXml || /<referenced-files\b|<file\s+path=/i.test(title)) {
    const recoveredPaths: ReferencedItem[] = [];
    const fileTagRegex = /<file\s+path="([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = fileTagRegex.exec(title)) !== null) {
      recoveredPaths.push({ path: m[1], type: 'file' });
    }
    const sanitized = title
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return {
      displayTitle: sanitized || recoveredPaths.map((f) => f.path).join(', ') || title,
      attachedFiles: recoveredPaths.length > 0 ? recoveredPaths : files,
    };
  }
  return { displayTitle: title, attachedFiles: files };
}

function matchTitleUrl(title: string, regex: RegExp) {
  const match = regex.exec(title);
  if (!match) return null;
  const matchedUrl = match[0];
  const url = matchedUrl.replace(TRAILING_URL_PUNCTUATION_RE, '');
  const displayTitle =
    `${title.slice(0, match.index)} ${title.slice(match.index + matchedUrl.length)}`
      .replace(/\s+/g, ' ')
      .trim();
  return { match, url, displayTitle };
}

export function parseLinearIssueReference(title: string): LinearIssueReference | null {
  const found = matchTitleUrl(title, LINEAR_ISSUE_URL_RE);
  if (!found) return null;
  return {
    issueKey: found.match[1].toUpperCase(),
    url: found.url,
    displayTitle: found.displayTitle,
  };
}

export function parseGitHubPullRequestReference(title: string): GitHubPullRequestReference | null {
  const found = matchTitleUrl(title, GITHUB_PULL_REQUEST_URL_RE);
  if (!found) return null;
  return {
    owner: found.match[1],
    repo: found.match[2],
    prNumber: Number(found.match[3]),
    url: found.url,
    displayTitle: found.displayTitle,
  };
}

export function parseGitHubIssueReference(title: string): GitHubIssueReference | null {
  const found = matchTitleUrl(title, GITHUB_ISSUE_URL_RE);
  if (!found) return null;
  return {
    owner: found.match[1],
    repo: found.match[2],
    issueNumber: Number(found.match[3]),
    url: found.url,
    displayTitle: found.displayTitle,
  };
}

function normalizeTextPart(text: string) {
  return text.replace(/\s+/g, ' ').trim();
}

function findNextTitleReference(title: string): TitleReferenceMatch | null {
  const linearMatch = LINEAR_ISSUE_URL_RE.exec(title);
  const githubPrMatch = GITHUB_PULL_REQUEST_URL_RE.exec(title);
  const matches: TitleReferenceMatch[] = [];

  if (linearMatch) {
    const matchedUrl = linearMatch[0];
    matches.push({
      kind: 'linearIssue',
      index: linearMatch.index,
      matchedUrl,
      reference: {
        issueKey: linearMatch[1].toUpperCase(),
        url: matchedUrl.replace(TRAILING_URL_PUNCTUATION_RE, ''),
        displayTitle: `${title.slice(0, linearMatch.index)} ${title.slice(
          linearMatch.index + matchedUrl.length,
        )}`
          .replace(/\s+/g, ' ')
          .trim(),
      },
    });
  }

  if (githubPrMatch) {
    const matchedUrl = githubPrMatch[0];
    matches.push({
      kind: 'githubPullRequest',
      index: githubPrMatch.index,
      matchedUrl,
      reference: {
        owner: githubPrMatch[1],
        repo: githubPrMatch[2],
        prNumber: Number(githubPrMatch[3]),
        url: matchedUrl.replace(TRAILING_URL_PUNCTUATION_RE, ''),
        displayTitle: `${title.slice(0, githubPrMatch.index)} ${title.slice(
          githubPrMatch.index + matchedUrl.length,
        )}`
          .replace(/\s+/g, ' ')
          .trim(),
      },
    });
  }

  if (matches.length === 0) return null;
  return matches.sort((a, b) => a.index - b.index)[0];
}

export function parseThreadTitleParts(title: string): ThreadTitlePart[] {
  const parts: ThreadTitlePart[] = [];
  let remaining = title;
  let consumed = 0;

  while (remaining) {
    const match = findNextTitleReference(remaining);
    if (!match) break;

    const referenceOffset = consumed + match.index;
    const before = normalizeTextPart(remaining.slice(0, match.index));
    if (before) parts.push({ id: `text:${consumed}:${before}`, kind: 'text', text: before });

    parts.push(
      match.kind === 'linearIssue'
        ? {
            id: `linearIssue:${referenceOffset}:${match.reference.url}`,
            kind: 'linearIssue',
            reference: match.reference,
          }
        : {
            id: `githubPullRequest:${referenceOffset}:${match.reference.url}`,
            kind: 'githubPullRequest',
            reference: match.reference,
          },
    );

    consumed = referenceOffset + match.matchedUrl.length;
    remaining = remaining.slice(match.index + match.matchedUrl.length);
  }

  const trailing = parts.length > 0 ? normalizeTextPart(remaining) : remaining;
  if (trailing) parts.push({ id: `text:${consumed}:${trailing}`, kind: 'text', text: trailing });

  return parts;
}

export interface ParsedThreadTitle {
  displayTitle: string;
  attachedFiles: ReferencedItem[];
  leadingCommand: {
    kind: LeadingPromptCommandKind;
    command: string | null;
    rest: string;
  };
  linearIssue: LinearIssueReference | null;
  githubPullRequest: GitHubPullRequestReference | null;
  titleParts: ThreadTitlePart[];
  visibleText: string;
}

export function parseThreadTitleForDisplay(title: string): ParsedThreadTitle {
  const { displayTitle, attachedFiles } = cleanThreadTitle(title);
  const leadingCommand = parseLeadingPromptCommand(displayTitle);
  const commandRest = leadingCommand.kind === 'slash' ? leadingCommand.rest : displayTitle;
  const titleParts = parseThreadTitleParts(commandRest);
  const linearIssue = titleParts.find((part) => part.kind === 'linearIssue')?.reference ?? null;
  const githubPullRequest =
    titleParts.find((part) => part.kind === 'githubPullRequest')?.reference ?? null;
  const visibleText = titleParts
    .flatMap((part) => (part.kind === 'text' ? [part.text] : []))
    .join(' ')
    .trim();

  return {
    displayTitle,
    attachedFiles,
    leadingCommand,
    linearIssue,
    githubPullRequest,
    titleParts,
    visibleText,
  };
}

const URL_LIKE_RE = /^[a-z][a-z0-9+.-]*:\/\/\S+/i;

/** Whether a title's first letter is shown in upper case: always, unless it starts with a URL. */
export function capitalizesTitle(text: string): boolean {
  return !URL_LIKE_RE.test(text.trimStart());
}

function titlePartText(part: ThreadTitlePart): string {
  if (part.kind === 'linearIssue') return part.reference.issueKey;
  if (part.kind === 'githubPullRequest') return `#${part.reference.prNumber}`;
  return part.text;
}

/**
 * A thread's title as one line of plain text: no attachment block (a title with
 * only attachments shows their file names), Linear issues and pull requests by
 * their number, and the first letter in upper case. `fallback` when it is empty.
 */
export function threadDisplayTitle(title: string | null | undefined, fallback = ''): string {
  if (!title) return fallback;
  const text = parseThreadTitleParts(cleanThreadTitle(title).displayTitle)
    .map(titlePartText)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return fallback;
  return capitalizesTitle(text) ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** The longest title the server accepts. */
const TITLE_MAX = 500;

/** The title to store for a text and its attachments: the bare text when the block does not fit. */
export function titleWithAttachments(files: readonly ReferencedItem[], text: string): string {
  const titled = serializeReferencedFiles(
    files.map(({ type, path }) => ({ type, path })),
    text,
  );
  return titled.length <= TITLE_MAX ? titled : text;
}

/** The text a rename field starts with: the title as written, without its attachment block. */
export function editableThreadTitle(title: string): string {
  return cleanThreadTitle(title).displayTitle;
}

/**
 * The title to store once the user edited `editableThreadTitle(title)` into
 * `edited`, keeping its attachments; null when nothing changed or it is empty.
 */
export function renamedThreadTitle(title: string, edited: string): string | null {
  const next = edited.trim();
  if (!next || next === editableThreadTitle(title).trim()) return null;
  return titleWithAttachments(cleanThreadTitle(title).attachedFiles, next);
}

/** A title's leading slash command (if any), and the rest of the title. */
interface LeadingSlashCommand {
  command: string | null;
  rest: string;
}

/**
 * Detect a leading `/slash-command` at the very start of a (already cleaned)
 * thread title. Returns the command name (without the leading slash) and the
 * remaining title text, so list/card surfaces can render the command as a chip
 * to match how it appears in the main thread's user message.
 *
 * Mirrors the slash-command grammar used by the prompt editor / UserMessageCard
 * (word chars, colons, dots, hyphens — e.g. `/skill-creator:skill-creator`).
 */
export function parseLeadingSlashCommand(title: string): LeadingSlashCommand {
  const parsed = parseLeadingPromptCommand(title);
  if (parsed.kind !== 'slash') return { command: null, rest: title };
  return { command: parsed.command, rest: parsed.rest };
}

export type LeadingPromptCommandKind = 'slash' | 'shell' | null;

/** A title's leading command (if any), its kind, and the rest of the title. */
interface LeadingPromptCommand {
  kind: LeadingPromptCommandKind;
  command: string | null;
  rest: string;
}

/**
 * Detect leading command-like prefixes in a thread title.
 *
 * `/name rest` is a slash/skill command. `! command` is a command-line prompt
 * and consumes the rest of the title as the shell command.
 */
export function parseLeadingPromptCommand(title: string): LeadingPromptCommand {
  const shellMatch = /^!\s*(\S.*)$/.exec(title);
  if (shellMatch) return { kind: 'shell', command: shellMatch[1].trim(), rest: '' };

  const slashMatch = /^\/([\w:.-]+)(?=\s|$)/.exec(title);
  if (!slashMatch) return { kind: null, command: null, rest: title };
  return {
    kind: 'slash',
    command: slashMatch[1],
    rest: title.slice(slashMatch[0].length).trimStart(),
  };
}
