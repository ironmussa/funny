import { useMemo } from 'react';

import { cn } from '@/lib/utils';

import { type PromptBlock, promptBlocks } from './prompt-blocks';

/** Text with its code spans in the code font: the backticks are all it leaves out. */
function InlineText({ text }: { text: string }) {
  return text.split(/(`[^`]+`)/).map((part, index) =>
    part.length > 2 && part.startsWith('`') && part.endsWith('`') ? (
      <code key={index} className="bg-muted rounded px-1 font-mono text-xs">
        {part.slice(1, -1)}
      </code>
    ) : (
      part
    ),
  );
}

function Block({ block }: { block: PromptBlock }) {
  if (block.type === 'code') {
    return (
      <pre className="bg-muted overflow-x-auto rounded p-2 font-mono text-xs">{block.text}</pre>
    );
  }
  if (block.type === 'text') {
    return (
      <p>
        <InlineText text={block.text} />
      </p>
    );
  }
  return (
    <div className={cn('flex gap-2', block.indent > 0 && 'pl-4')}>
      <span className="text-muted-foreground shrink-0">{block.marker}</span>
      <p className="min-w-0">
        <InlineText text={block.text} />
      </p>
    </div>
  );
}

/** A prompt with its lists and code laid out, and every word of it shown. */
export function PromptText({ prompt }: { prompt: string }) {
  const blocks = useMemo(() => promptBlocks(prompt), [prompt]);
  return (
    <div className="space-y-2 text-sm leading-relaxed break-words">
      {blocks.map((block, index) => (
        <Block key={index} block={block} />
      ))}
    </div>
  );
}
