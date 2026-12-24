/** A statement up to this long stays on one line. */
const MAX_LINE_CHARS = 72;

/**
 * Escapes, quoted strings, comments, brackets and operators (a `;` with the space or
 * line break after it); any other character alone.
 */
const TOKEN_RE =
  /\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|`(?:\\[\s\S]|[^`\\])*`|(?<=^|\s)#[^\n]*|<<|;;|;[^\S\n]*\n?|&&|\|\||\|&|[\s\S]/g;

/** `; do` and `; then` read as one line with what they belong to. */
const BLOCK_START_RE = /^\s*(?:do|then)\b/;

const CHAIN_OPERATORS = new Set(['&&', '||', '|', '|&']);

/** A quote left open, or a string whose `$(…)` holds quotes of its own. */
function isBrokenString(token: string): boolean {
  if (token === '"' || token === "'" || token === '`') return true;
  if (!token.startsWith('"') || !token.includes('$(')) return false;
  return token.split('(').length !== token.split(')').length;
}

/** What this formatter does not follow: here-documents, line continuations, open quotes. */
function isUnsupported(token: string): boolean {
  return token === '<<' || token === '\\\n' || isBrokenString(token);
}

function bracketStep(token: string): number {
  if (token === '(' || token === '{') return 1;
  return token === ')' || token === '}' ? -1 : 0;
}

/** One statement: on one line when it fits, else one line per chained command. */
function layOutStatement(parts: string[], end: string): string {
  const [first, ...rest] = parts;
  const lines = [first.trimEnd(), ...rest.map((part) => part.trim())];
  const whole = lines.join(' ') + end;
  return whole.length <= MAX_LINE_CHARS ? whole : lines.join('\n  ') + end;
}

type Piece = { kind: 'text' | 'chain' | 'end' | 'newline'; token: string };

function pieceKind(token: string, rest: string): Piece['kind'] {
  if (CHAIN_OPERATORS.has(token)) return 'chain';
  if (token === '\n') return 'newline';
  return /^;(?!;)/.test(token) && !BLOCK_START_RE.test(rest) ? 'end' : 'text';
}

/** The command's tokens, its operators told apart outside brackets; null when it cannot be followed. */
function readPieces(source: string): Piece[] | null {
  const pieces: Piece[] = [];
  let depth = 0;
  for (const { 0: token, index } of source.matchAll(TOKEN_RE)) {
    depth += bracketStep(token);
    if (depth < 0 || isUnsupported(token)) return null;
    const kind = depth === 0 ? pieceKind(token, source.slice(index + token.length)) : 'text';
    pieces.push({ kind, token });
  }
  return depth === 0 ? pieces : null;
}

/**
 * A shell command laid out to be read: each `;` statement on its own line, and
 * a long chain broken before its `&&`, `||` and `|`. Only whitespace between
 * commands changes. A command it cannot follow (a here-document, an open
 * quote or bracket) comes back as it is. For display, never to run.
 */
export function formatShellCommand(command: string): string {
  const source = command.trim();
  const pieces = readPieces(source);
  if (!pieces) return source;

  const lines: string[] = [];
  let parts = [''];
  for (const { kind, token } of pieces) {
    if (kind === 'chain') {
      parts.push(token);
    } else if (kind === 'text') {
      parts[parts.length - 1] += token;
    } else {
      lines.push(layOutStatement(parts, kind === 'end' ? ';' : ''));
      parts = [''];
    }
  }
  if (parts.length > 1 || parts[0]) lines.push(layOutStatement(parts, ''));
  return lines.join('\n');
}
