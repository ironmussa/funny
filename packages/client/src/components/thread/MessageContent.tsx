import { Check, Copy } from 'lucide-react';
import { memo } from 'react';

import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';

import { SatteriMessageContent } from './SatteriMessageContent';

/**
 * The sole thread markdown renderer. Sätteri emits sanitized HTML; a WASM
 * failure preserves the source as plain text rather than switching engines.
 */
export const MessageContent = memo(function MessageContent({
  content,
  basePath,
  githubRefs,
}: {
  content: string;
  /** Folder relative links resolve against; defaults to the active thread's workspace. */
  basePath?: string | null;
  /** Show references to the project's issues and PRs as chips (a thread's messages). */
  githubRefs?: boolean;
}) {
  return <SatteriMessageContent content={content} basePath={basePath} githubRefs={githubRefs} />;
});

/** Shown on hover. A touch screen has none: there it would copy unseen, so it is left out. */
export function CopyButton({ content }: { content: string }) {
  const [copied, copy] = useCopyToClipboard();

  return (
    <button
      type="button"
      onClick={() => copy(content)}
      className="msg-copy-btn bg-background/80 text-muted-foreground hover:bg-muted hover:text-foreground absolute top-0.5 right-3 rounded p-1 opacity-0 transition-opacity group-hover/msg:opacity-100 [@media(hover:none)]:hidden"
      aria-label="Copy message"
      data-testid="message-copy"
    >
      {copied ? (
        <Check className="icon-sm copy-feedback-icon text-status-success" />
      ) : (
        <Copy className="icon-sm copy-feedback-icon" />
      )}
    </button>
  );
}
