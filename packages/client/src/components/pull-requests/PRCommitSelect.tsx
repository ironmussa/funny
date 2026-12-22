import type { PRCommit } from '@funny/shared';
import { GitCommitHorizontal } from 'lucide-react';

import { AuthorBadge } from '@/components/AuthorBadge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

function firstLine(message: string): string {
  return message.split('\n')[0];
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
  return (
    <Select value={value} onValueChange={onValueChange} disabled={loading && commits.length === 0}>
      <SelectTrigger
        textSize="compact"
        className="h-6 w-auto max-w-[400px]"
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
        {commits.map((c) => (
          <SelectItem key={c.sha} value={c.sha} data-testid={`${testIdPrefix}-${shortSha(c.sha)}`}>
            <div className="flex flex-col gap-0.5 py-0.5">
              <span className="text-compact truncate">{firstLine(c.message)}</span>
              <span className="text-muted-foreground text-2xs flex items-center gap-1">
                <span className="font-mono">{shortSha(c.sha)}</span>
                {c.author?.login && (
                  <>
                    <span>&middot;</span>
                    {/* No link: a click here picks the commit. */}
                    <AuthorBadge
                      name={c.author.login}
                      avatarUrl={c.author.avatar_url}
                      className="shrink-0"
                    />
                  </>
                )}
                {c.date && (
                  <>
                    <span>&middot;</span>
                    <span>{new Date(c.date).toLocaleDateString()}</span>
                  </>
                )}
              </span>
            </div>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
