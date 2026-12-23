import { MessageSquare } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { MarkdownBody } from '@/components/MarkdownBody';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { githubLoginAvatarUrl } from '@/lib/author-avatar';

import { GutterAvatar, TimelineRow } from './PRTimeline';

interface PRCommentComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  posting: boolean;
  currentUserLogin?: string;
  repoUrl: string | null;
}

/** The avatar a GitHub login has, for the signed-in member's own box. */
function avatarOf(login: string | undefined): string | null {
  return login ? githubLoginAvatarUrl(login) : null;
}

/**
 * The new-comment box at the end of the timeline, as on GitHub: the member's
 * avatar on the line, a Markdown field with Write and Preview, and Comment
 * (Ctrl+Enter / ⌘+Enter).
 */
export function PRCommentComposer({
  value,
  onChange,
  onSubmit,
  posting,
  currentUserLogin,
  repoUrl,
}: PRCommentComposerProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const canSubmit = !!value.trim() && !posting;

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (canSubmit) onSubmit();
    }
  };

  return (
    <TimelineRow
      gutter={<GutterAvatar login={currentUserLogin} url={avatarOf(currentUserLogin)} />}
      testId="pr-comment-composer"
    >
      <div className="border-border bg-background flex flex-col rounded-md border">
        <Tabs
          value={tab}
          onValueChange={(next) => setTab(next === 'preview' ? 'preview' : 'write')}
        >
          <div className="bg-muted/40 flex items-center px-1">
            <TabsList variant="underline" className="w-full justify-start">
              <TabsTrigger
                variant="underline"
                value="write"
                data-testid="pr-comment-composer-write"
              >
                {t('review.pullRequests.composer.write', 'Write')}
              </TabsTrigger>
              <TabsTrigger
                variant="underline"
                value="preview"
                data-testid="pr-comment-composer-preview"
              >
                {t('review.pullRequests.composer.preview', 'Preview')}
              </TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="write">
            <div className="p-2">
              <Textarea
                size="sm"
                rows={4}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={t('review.pullRequests.newCommentPlaceholder', 'Leave a comment…')}
                aria-label={t('review.pullRequests.composer.label', 'New comment')}
                className="resize-y"
                data-testid="pinned-pr-new-comment-textarea"
              />
            </div>
          </TabsContent>
          <TabsContent value="preview">
            <div className="min-h-24 p-2">
              {value.trim() ? (
                <MarkdownBody body={value} repoUrl={repoUrl} />
              ) : (
                <span className="text-muted-foreground text-xs italic">
                  {t('review.pullRequests.composer.nothingToPreview', 'Nothing to preview')}
                </span>
              )}
            </div>
          </TabsContent>
          <div className="flex items-center justify-between gap-2 px-2 pb-2">
            <span className="text-muted-foreground text-2xs flex items-center gap-1">
              {t('review.pullRequests.composer.markdownHint', 'Markdown is supported')}
              <span aria-hidden>·</span>
              <Kbd>Ctrl</Kbd>
              <Kbd>Enter</Kbd>
            </span>
            <Button
              size="xs"
              disabled={!canSubmit}
              onClick={onSubmit}
              data-testid="pinned-pr-new-comment-send"
            >
              {posting ? <Spinner size="xs" /> : <MessageSquare className="icon-xs" />}
              {t('review.pullRequests.composer.comment', 'Comment')}
            </Button>
          </div>
        </Tabs>
      </div>
    </TimelineRow>
  );
}
