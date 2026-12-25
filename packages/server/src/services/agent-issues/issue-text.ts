/**
 * @domain subdomain: Agent Issues
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 *
 * What of an issue's text reaches an agent, and the line funny adds to what an
 * agent writes (openspec project-orchestrator-tools, D4 and D6). Pure.
 *
 * Issue text is the one place the issue tools hand an agent words written by
 * people outside the project. Only the text of accounts that write to the
 * repository passes, and the factory's own comments (its marker, written by an
 * App account, which no person can post as).
 */
import type { FactoryIssueText } from '../factory/host/index.js';

/** The line every issue and comment an agent writes carries, hidden in the rendered text. */
export const AGENT_ISSUE_MARKER = '<!-- funny:agent-issue -->';
/** The factory's own comments (`PR_COMMENT_MARKER` of the factory's roles). */
const FACTORY_MARKER = '<!-- funny-factory -->';

/** An issue's text as an agent reads it. */
export interface FilteredIssueText {
  title: string;
  /** Who opened it, or null when the tracker did not say. */
  author: string | null;
  /** The body, or null when it was left out. */
  body: string | null;
  /** Why the body was left out, or null. */
  bodyLeftOut: string | null;
  comments: Array<{ author: string; body: string }>;
  /** How many comments were left out. */
  commentsLeftOut: number;
}

/** An App's account: no person can post as one. */
const isAppAccount = (login: string): boolean => login.endsWith('[bot]');

/** Whether a comment is funny's own: its marker, from an App's account. */
const isFunnysOwn = (author: string, body: string): boolean =>
  isAppAccount(author) && (body.includes(FACTORY_MARKER) || body.includes(AGENT_ISSUE_MARKER));

/** The text a writer of the repository or funny itself wrote; the rest is counted. */
export function filterIssueText(text: FactoryIssueText): FilteredIssueText {
  const opener = text.author ?? null;
  const bodyPasses =
    opener?.role === 'writer' || (opener ? isFunnysOwn(opener.login, text.body) : false);
  let bodyLeftOut: string | null = null;
  if (!bodyPasses) {
    bodyLeftOut =
      opener?.role === 'other'
        ? `left out: @${opener.login} has no write access to the repository`
        : 'left out: the tracker did not say whether its author writes to the repository';
  }
  const comments = text.comments.filter(
    (comment) => comment.role === 'writer' || isFunnysOwn(comment.author, comment.body),
  );
  return {
    title: text.title,
    author: opener?.login ?? null,
    body: bodyPasses ? text.body : null,
    bodyLeftOut,
    comments: comments.map(({ author, body }) => ({ author, body })),
    commentsLeftOut: text.comments.length - comments.length,
  };
}

/**
 * `body` with funny's marker and a visible line naming funny and the owner. The
 * owner is named without `@`, so GitHub notifies nobody.
 */
export function withAttribution(
  body: string,
  ownerName: string,
  what: 'Opened' | 'Written',
  by: 'agent' | 'member' = 'agent',
): string {
  const line = `_${what} from funny by ${ownerName}${by === 'agent' ? ', through an agent' : ''}._`;
  return `${body.trimEnd()}\n\n${AGENT_ISSUE_MARKER}\n${line}`;
}
