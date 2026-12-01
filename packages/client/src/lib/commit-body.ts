/**
 * Joins the hard line breaks a commit body was wrapped with (git's ~72
 * columns) so the text can wrap to the width it is shown at. Blank lines
 * (paragraphs), list items and indented lines (code, quotes) keep their breaks.
 */
export function reflowCommitBody(body: string): string {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    const prev = out.length > 0 ? out[out.length - 1] : undefined;
    if (prev !== undefined && prev.trim() !== '' && line.trim() !== '' && !startsBlock(line)) {
      out[out.length - 1] = `${prev.trimEnd()} ${line.trim()}`;
    } else {
      out.push(line);
    }
  }
  return out.join('\n');
}

function startsBlock(line: string): boolean {
  return /^\s/.test(line) || /^([-*+>]|\d+[.)])\s/.test(line) || /^[\w-]+:\s/.test(line);
}
