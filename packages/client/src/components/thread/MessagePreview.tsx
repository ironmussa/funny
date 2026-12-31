import { cleanThreadTitle } from '@funny/shared/thread-title';

import { MessageContent } from './MessageContent';

/**
 * A message as the conversation shows it, in what opens on hover (a queued
 * message's card, the timeline's tooltip). One text size for all of it, the
 * tooltip's: code and headings do not take the conversation's.
 * Code is a little smaller, since its wider letters look bigger at the same size.
 */
export function MessagePreview({ content }: { content: string }) {
  return (
    <div className="text-xs leading-relaxed break-words [--code-font-size:1em] [&_:is(h1,h2,h3,h4)]:text-[1em] [&_code]:text-[0.92em]">
      <MessageContent content={cleanThreadTitle(content).displayTitle || content} />
    </div>
  );
}
