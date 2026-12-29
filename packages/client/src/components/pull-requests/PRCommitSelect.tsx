import type { PRCommit, PRCommitAuthor, PRCommitChecks } from '@funny/shared';
import { Check, GitCommitHorizontal, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { AuthorBadge } from '@/components/AuthorBadge';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { useMinuteTick } from '@/hooks/use-minute-tick';

import { timeAgo } from './time-ago';

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

function firstLine(message: string): string {
  return message.split('\n')[0];
}

interface CommitDay {
  /** The day as the user reads it, or null for a commit without a valid date. */
  day: string | null;
  commits: PRCommit[];
}

/** The commits in their order, split where the day changes. */
function groupByDay(commits: PRCommit[], language: string): CommitDay[] {
  const format = new Intl.DateTimeFormat(language, { dateStyle: 'medium' });
  const groups: CommitDay[] = [];
  for (const commit of commits) {
    const date = new Date(commit.date);
    const day = Number.isNaN(date.getTime()) ? null : format.format(date);
    const last = groups.at(-1);
    if (last && last.day === day) last.commits.push(commit);
    else groups.push({ day, commits: [commit] });
  }
  return groups;
}

/** Every author of the commit; without that list, the one GitHub linked or the git name. */
function commitAuthors(commit: PRCommit): PRCommitAuthor[] {
  if (commit.authors?.length) return commit.authors;
  if (commit.author) return [{ name: commit.author.login, avatar_url: commit.author.avatar_url }];
  return commit.author_name ? [{ name: commit.author_name, avatar_url: '' }] : [];
}

const MAX_AUTHORS = 3;

const CHECKS_ICON: Record<PRCommitChecks['state'], ReactNode> = {
  passed: <Check className="text-status-success size-3 shrink-0" />,
  failed: <X className="text-status-error size-3 shrink-0" />,
  running: <Spinner size="xs" className="shrink-0" />,
};

/** The line under a commit's title: SHA, authors, how long ago, and its checks. */
function CommitMeta({ commit }: { commit: PRCommit }) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  const authors = commitAuthors(commit);
  const { checks } = commit;
  return (
    <span className="text-muted-foreground text-2xs flex items-center gap-1">
      <span className="font-mono">{shortSha(commit.sha)}</span>
      {authors.length > 0 && <span>&middot;</span>}
      {/* No link: a click here picks the commit. */}
      {authors.slice(0, MAX_AUTHORS).map((author) => (
        <AuthorBadge key={author.name} name={author.name} avatarUrl={author.avatar_url} />
      ))}
      {authors.length > MAX_AUTHORS && <span>+{authors.length - MAX_AUTHORS}</span>}
      {commit.date && (
        <>
          <span>&middot;</span>
          <span className="shrink-0">{timeAgo(commit.date, now)}</span>
        </>
      )}
      {checks && (
        <>
          <span>&middot;</span>
          <span
            role="img"
            className="flex shrink-0 items-center gap-0.5"
            aria-label={t(
              'review.pullRequests.commitChecks',
              '{{passed}} of {{total}} checks passed',
              { passed: checks.passed, total: checks.total },
            )}
            data-testid={`pr-commit-checks-${shortSha(commit.sha)}`}
          >
            {CHECKS_ICON[checks.state]}
            {checks.passed}/{checks.total}
          </span>
        </>
      )}
    </span>
  );
}

interface PRCommitSelectProps {
  commits: PRCommit[];
  value: string;
  onValueChange: (value: string) => void;
  loading?: boolean;
  testIdPrefix?: string;
}

/**
 * Commit picker dropdown shared by PR detail and squash-commit detail dialogs.
 * Selects either `'all'` (the full PR / squash commit) or one commit SHA.
 */
export function PRCommitSelect({
  commits,
  value,
  onValueChange,
  loading = false,
  testIdPrefix = 'pr-detail-commit',
}: PRCommitSelectProps) {
  const { t, i18n } = useTranslation();
  return (
    <Select value={value} onValueChange={onValueChange} disabled={loading && commits.length === 0}>
      <SelectTrigger
        size="xs"
        className="w-auto max-w-[400px]"
        data-testid={`${testIdPrefix}-select`}
      >
        {loading && commits.length === 0 ? (
          <Spinner className="mr-1 size-3 shrink-0" />
        ) : (
          <GitCommitHorizontal className="text-muted-foreground mr-1 size-3 shrink-0" />
        )}
        <SelectValue placeholder="All commits">
          {value === 'all' ? (
            <span className="text-compact">
              {loading && commits.length === 0
                ? 'Loading commits…'
                : `All commits (${commits.length})`}
            </span>
          ) : (
            <span className="text-compact truncate">
              {firstLine(commits.find((c) => c.sha === value)?.message ?? value)}
            </span>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="start" className="max-w-[480px]">
        <SelectItem value="all" data-testid={`${testIdPrefix}-all`}>
          <span className="text-compact">All commits ({commits.length})</span>
        </SelectItem>
        {groupByDay(commits, i18n.language).map((group) => (
          <SelectGroup key={group.commits[0].sha}>
            {group.day && (
              <SelectLabel>
                {t('review.pullRequests.commitsOn', 'Commits on {{date}}', { date: group.day })}
              </SelectLabel>
            )}
            {group.commits.map((c) => (
              <SelectItem
                key={c.sha}
                value={c.sha}
                data-testid={`${testIdPrefix}-${shortSha(c.sha)}`}
              >
                <div className="flex flex-col gap-0.5 py-0.5">
                  <span className="text-compact truncate">{firstLine(c.message)}</span>
                  <CommitMeta commit={c} />
                </div>
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}
