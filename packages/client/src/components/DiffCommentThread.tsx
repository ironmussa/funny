import type { PRReviewThread } from '@funny/shared';
import { CheckCircle2, Clock, MessageSquare } from 'lucide-react';

import { AuthorBadge } from '@/components/AuthorBadge';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { cn } from '@/lib/utils';

interface DiffCommentThreadProps {
  thread: PRReviewThread;
  className?: string;
}

function formatRelativeTime(dateStr: string, now: number): string {
  const date = new Date(dateStr);
  const diffMs = now - date.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  return date.toLocaleDateString();
}

export function DiffCommentThread({ thread, className }: DiffCommentThreadProps) {
  const now = useMinuteTick();
  return (
    <div
      className={cn(
        'max-h-80 w-80 overflow-y-auto rounded-lg border border-border bg-background p-3 shadow-lg',
        className,
      )}
      data-testid={`comment-thread-${thread.id}`}
    >
      {/* Thread header */}
      <div className="text-muted-foreground text-2xs mb-2 flex items-center gap-2">
        <MessageSquare className="size-3" />
        <span className="font-mono">{thread.path}</span>
        {thread.line && <span>line {thread.line}</span>}
        <div className="flex-1" />
        {thread.is_resolved && (
          <span className="text-status-success flex items-center gap-0.5">
            <CheckCircle2 className="size-3" /> Resolved
          </span>
        )}
        {thread.is_outdated && (
          <span className="text-status-warning flex items-center gap-0.5">
            <Clock className="size-3" /> Outdated
          </span>
        )}
      </div>

      {/* Comments */}
      <div className="space-y-2">
        {thread.comments.map((comment) => (
          <div
            key={comment.id}
            className="border-border/50 rounded-md border p-2"
            data-testid={`comment-${comment.id}`}
          >
            <div className="mb-1 flex items-center gap-1.5">
              <AuthorBadge
                name={comment.author}
                avatarUrl={comment.author_avatar_url}
                githubLogin={comment.author}
                size="xs"
                variant="plain"
                className="text-compact font-medium"
              />
              {comment.author_association && comment.author_association !== 'NONE' && (
                <span className="bg-muted text-muted-foreground text-3xs rounded px-1">
                  {comment.author_association.toLowerCase()}
                </span>
              )}
              <span className="text-muted-foreground text-2xs ml-auto">
                {formatRelativeTime(comment.created_at, now)}
              </span>
            </div>
            <div className="text-foreground/90 text-compact leading-relaxed whitespace-pre-wrap">
              {comment.body}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
