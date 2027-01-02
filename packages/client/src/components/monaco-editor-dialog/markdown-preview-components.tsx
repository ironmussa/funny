import type { Components } from 'react-markdown';

import { WithTooltip } from '@/components/ui/tooltip';
import { openFilePreview } from '@/lib/editor-utils';
import { resolveDocumentTarget } from '@/lib/markdown-file-links';
import { toRawFileSrc } from '@/lib/raw-file-src';
import { cn } from '@/lib/utils';
import { getVisualizerForFence } from '@/lib/visualizer-registry';

const codeComponents: Components = {
  code({ className, children, ...props }) {
    const match = /language-(\w+)/.exec(className || '');
    const lang = match?.[1];

    const visualizer = lang ? getVisualizerForFence(lang) : undefined;
    if (visualizer) {
      const Visualizer = visualizer.Component;
      return <Visualizer source={String(children).trim()} />;
    }

    if (className) {
      return (
        <code className={cn('text-xs', className)} {...props}>
          {children}
        </code>
      );
    }

    return (
      <code className="bg-muted rounded px-1.5 py-0.5 text-xs" {...props}>
        {children}
      </code>
    );
  },
  pre({ children }) {
    return <pre className="bg-muted/50 overflow-auto rounded-md p-3 text-sm">{children}</pre>;
  },
};

/**
 * How the preview of the Markdown file `filePath` draws its elements. Its
 * relative links and images name files beside it, which the browser would look
 * for under funny's own address: a link opens the file in the preview (its
 * `href` is the raw file, for a new tab), an image loads from the runner.
 */
export function markdownPreviewComponents(filePath: string): Components {
  return {
    ...codeComponents,
    a({ href, title, children }) {
      const target = resolveDocumentTarget(href, filePath);
      if (target) {
        return (
          <WithTooltip label={title ?? target}>
            <a
              href={toRawFileSrc(target)}
              data-testid="markdown-preview-file-link"
              onClick={(event) => {
                if (event.ctrlKey || event.metaKey || event.shiftKey) return;
                event.preventDefault();
                openFilePreview(target);
              }}
            >
              {children}
            </a>
          </WithTooltip>
        );
      }
      const isPageAnchor = href?.startsWith('#');
      return (
        <WithTooltip label={title}>
          <a
            href={href}
            target={isPageAnchor ? undefined : '_blank'}
            rel={isPageAnchor ? undefined : 'noopener noreferrer'}
          >
            {children}
          </a>
        </WithTooltip>
      );
    },
    img({ src, alt, title, width, height }) {
      const target = resolveDocumentTarget(src, filePath);
      return (
        <img
          src={target ? toRawFileSrc(target) : src}
          alt={alt ?? ''}
          title={title}
          width={width}
          height={height}
        />
      );
    },
  };
}
