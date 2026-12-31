import { useAsyncHighlight } from '@/hooks/use-async-highlight';

/** More than a header's line can show: a command may carry a whole script. */
const MAX_HIGHLIGHTED_CHARS = 400;

/**
 * Code inside a line of text, highlighted once its grammar is loaded and plain
 * before that. What it does not color has the color of the line around it.
 */
export function HighlightedLine({ code, language }: { code: string; language: string }) {
  const head = code.slice(0, MAX_HIGHLIGHTED_CHARS);
  const html = useAsyncHighlight(head, language);
  if (html === null) return code;
  return (
    <>
      <span dangerouslySetInnerHTML={{ __html: html }} />
      {code.slice(MAX_HIGHLIGHTED_CHARS)}
    </>
  );
}
