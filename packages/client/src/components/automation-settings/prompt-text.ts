/** Code, which stays as it is, or what Markdown would hide: raw HTML and link definitions. */
const CODE_OR_HIDDEN =
  /^[ \t]*```[\s\S]*?^[ \t]*```|`[^`\n]*(?:\n(?![ \t]*\n)[^`\n]*)*`|<|^[ \t]*\[(?=[^\]\n]*\]:)/gm;

/**
 * A prompt to show as Markdown to who decides whether it runs: nothing it says may
 * disappear, so an HTML comment or a tag is read as it was written.
 */
export const promptMarkdown = (prompt: string) =>
  prompt.replace(CODE_OR_HIDDEN, (found) =>
    found.includes('`') ? found : found.replace(/[<[]/, '\\$&'),
  );
