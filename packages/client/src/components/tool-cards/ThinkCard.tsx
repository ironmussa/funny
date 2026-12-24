import type { JsonObject } from '@funny/shared/json';
import { Suspense, lazy, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { TruncatedText } from '@/components/ui/truncated-text';
import { remarkPlugins, markdownProseClassName } from '@/lib/markdown-components';

import { showsCallSummary } from './call-summary';
import { ToolContentArea } from './MobileContentPreview';
import { ToolCardChevron } from './ToolCardChevron';
// Security ME-9: rehypeSanitize is mandatory on every ReactMarkdown sink
// (see MessageContent.tsx). Lazy-loaded alongside react-markdown.
const LazyMarkdown = lazy(() =>
  Promise.all([import('react-markdown'), import('rehype-sanitize')]).then(
    ([{ default: ReactMarkdown }, { default: rehypeSanitize }]) => ({
      default: function ThinkMarkdown({ content }: { content: string }) {
        return (
          <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={[rehypeSanitize]}>
            {content}
          </ReactMarkdown>
        );
      },
    }),
  ),
);

function getThinkingPreview(content: string): string {
  return content
    .replace(/^[\s>#*-]+/gm, '')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function ThinkCard({
  parsed,
  output,
  running = false,
  hideLabel,
  displayTime,
}: {
  parsed: JsonObject;
  output?: string;
  /** The call is still in progress (`pendingToolCallIds`). */
  running?: boolean;
  hideLabel?: boolean;
  displayTime?: string | null;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  // SAFETY: Think inputs carry their text in content or description, both strings.
  const content = output || (parsed.content as string) || (parsed.description as string) || '';

  if (!content) return null;

  const preview = getThinkingPreview(content);
  const showSummary = showsCallSummary({ running, expanded, hideLabel });

  return (
    <div
      data-expanded={expanded}
      className="tool-card-frame max-w-full overflow-hidden rounded-lg text-sm"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="hover:bg-accent/30 flex w-full items-center gap-2 overflow-hidden rounded-md px-3 py-1.5 text-left text-sm"
      >
        {!hideLabel && (
          <span className="text-muted-foreground shrink-0 font-mono font-medium">
            {t('tools.thinking')}
          </span>
        )}
        <ToolCardChevron expanded={expanded} />
        {showSummary && !expanded && preview && (
          <TruncatedText
            text={preview}
            mono={false}
            data-testid="think-card-preview"
            className="flex-1"
          />
        )}
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {displayTime && (
            <span className="text-muted-foreground text-2xs shrink-0 tabular-nums">
              {displayTime}
            </span>
          )}
        </span>
      </button>
      {expanded && (
        <ToolContentArea viewportProps={{ className: 'max-h-[50vh] scroll-fade-none' }}>
          <div className="px-4 py-3" data-testid="think-card-content">
            <div className={markdownProseClassName}>
              <Suspense
                fallback={
                  <pre className="text-muted-foreground font-mono text-xs leading-relaxed break-all whitespace-pre-wrap">
                    {content}
                  </pre>
                }
              >
                <LazyMarkdown content={content} />
              </Suspense>
            </div>
          </div>
        </ToolContentArea>
      )}
    </div>
  );
}
