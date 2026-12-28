/** A line that goes on with the one before: not blank, nor a list item, a title, a quote or a fence. */
const CONTINUES = /([^\s])[ \t]*\n[ \t]*(?!\s|[-*+#>|]|\d+[.)] |```)/g;

/** A fenced block, whose lines are all kept. */
const FENCE = /(^[ \t]*```[\s\S]*?^[ \t]*```)/m;

/**
 * A prompt as it is read. A file breaks its lines at some width, and a narrower box
 * would break them again in the middle: the lines of one paragraph are joined. Only
 * spaces and line breaks change, never a word.
 */
export const unwrappedPrompt = (prompt: string) =>
  prompt
    .trim()
    .split(FENCE)
    .map((part) => (FENCE.test(part) ? part : part.replace(CONTINUES, '$1 ')))
    .join('');
