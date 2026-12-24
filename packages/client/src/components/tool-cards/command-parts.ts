/**
 * Splits a shell command into the commands it chains (`;`, `&&`, `||`, a new
 * line), to know which of them print something and what their output may hold.
 * Not a shell parser: quotes, substitutions, comments and heredocs are skipped,
 * anything stranger only makes the hints poorer.
 */

import { extToHljsLang } from '@/hooks/use-highlight';

interface CommandPart {
  /** The command without the body of its heredocs. */
  text: string;
  /** Its standard output goes to a file. */
  redirected: boolean;
}

/** A line some command prints on purpose between two outputs (`echo "=== b"`). */
export interface OutputMarker {
  text: string;
  /** Only the start of the line is known (`echo "=== $f"`). */
  prefix: boolean;
}

export interface CommandChain {
  /** The chained commands that print something. */
  printing: string[];
  /** Extensions of the files they print, as the detection model names them. */
  hints: string[];
  markers: OutputMarker[];
}

/** A heredoc: the rest of the line that opens it, then its body and closing tag. */
const HEREDOC = /((?<!<)<<-?\s*(['"]?)([A-Za-z_]\w*)\2[^\n]*\n)[\s\S]*?^\s*\3[ \t]*$/gm;
/** One shell token: an escape, a quoted text, a comment, an operator, or plain characters. */
const TOKEN =
  /\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|`[^`]*`|(?<!\S)#[^\n]*|\$\(|&&|\|\||(?<!\w)2>>?(?:&\d)?|>&\d|>\(|>>?|[^\\'"`#$&|>;()\n\s]+|[\s\S]/g;
const SEPARATORS = new Set([';', '\n', '&&', '||']);

/** How deep in `$(…)` the text is after `token`: a separator in there chains nothing. */
function substitutionDepth(depth: number, token: string): number {
  if (token === '$(' || (depth > 0 && token === '(')) return depth + 1;
  return depth > 0 && token === ')' ? depth - 1 : depth;
}

function splitCommand(command: string): CommandPart[] {
  const parts: CommandPart[] = [{ text: '', redirected: false }];
  let depth = 0;
  for (const [token] of command.replace(HEREDOC, '$1').matchAll(TOKEN)) {
    const part = parts[parts.length - 1];
    depth = substitutionDepth(depth, token);
    // A pipe at the end of a line goes on in the next one.
    const continues = token === '\n' && /\|\s*$/.test(part.text);
    if (depth === 0 && SEPARATORS.has(token) && !continues) {
      parts.push({ text: '', redirected: false });
      continue;
    }
    part.redirected ||= token === '>' || token === '>>';
    if (!token.startsWith('#')) part.text += token;
  }
  return parts.flatMap(({ text, redirected }) =>
    text.trim() ? [{ text: text.trim(), redirected }] : [],
  );
}

/** Shell words before the command itself: `do cat x`, `(cat x`, `then cat x`. */
const LEADING = /^(?:(?:do|then|else|time|\{|\()\s*(?=\s|\W|\w))+(?<=[\s({])/;
const SILENT =
  /^(?:cd|export|set|unset|source|\.|mkdir|rm|mv|cp|touch|sleep|true|false|:|wait|pushd|popd|kill|chmod|ln|for|while|until|if|do|then|else|done|fi|case|esac|break|continue|[)}]|[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\$\([^)]*\)|\S*)$)(?=\s|$|[)};])/;
const READER = /^(?:cat|head|tail|less|more|bat|sed|awk|nl|Get-Content|gc|type|git\s+show)\s/;
const FILE_EXTENSION = /[\w\]})*-]\.([A-Za-z0-9]+)(?=$|[\s"'|)])/g;

/** The names the model uses for what these extensions hold. */
const MODEL_LABELS = new Map(
  Object.entries({
    tsx: 'ts',
    jsx: 'js',
    mjs: 'js',
    cjs: 'js',
    mdx: 'md',
    markdown: 'md',
    yml: 'yaml',
    bash: 'sh',
    zsh: 'sh',
  }),
);

function printedExtensions(command: string): string[] {
  if (!READER.test(command)) return [];
  return [...command.matchAll(FILE_EXTENSION)].flatMap((match) => {
    const extension = match[1].toLowerCase();
    if (extToHljsLang(extension) === 'plaintext') return [];
    return [MODEL_LABELS.get(extension) ?? extension];
  });
}

/** The lines an `echo` / `printf` of a fixed text prints. */
function printedMarkers(command: string): OutputMarker[] {
  const match = /^(?:echo|printf)\s+(?:-[a-zA-Z]+\s+)*(["']?)(.*)\1$/s.exec(command);
  if (!match) return [];
  return match[2].split(/\\n|\n/).flatMap((line): OutputMarker[] => {
    const variable = match[1] === "'" ? -1 : line.search(/[$`%]/);
    const text = (variable === -1 ? line : line.slice(0, variable)).trim();
    if (variable === -1) return text ? [{ text, prefix: false }] : [];
    // `# $f` would match every Markdown heading.
    return text.length >= 2 && !/^#+$/.test(text) ? [{ text, prefix: true }] : [];
  });
}

/** What a command chains, or null when it is a single command (or pipe). */
export function parseCommandChain(command: string): CommandChain | null {
  const parts = splitCommand(command);
  if (parts.length < 2) return null;
  const printing = parts
    .filter((part) => !part.redirected)
    .map((part) => part.text.replace(LEADING, ''))
    .filter((text) => text !== '' && !SILENT.test(text));
  return {
    printing,
    hints: [...new Set(printing.flatMap(printedExtensions))],
    markers: printing.flatMap(printedMarkers),
  };
}
