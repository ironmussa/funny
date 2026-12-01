/** C escapes git uses in a quoted path, mapped to the byte they stand for. */
const ESCAPES = new Map<string, number>([
  ['a', 0x07],
  ['b', 0x08],
  ['t', 0x09],
  ['n', 0x0a],
  ['v', 0x0b],
  ['f', 0x0c],
  ['r', 0x0d],
  ['"', 0x22],
  ['\\', 0x5c],
]);

/**
 * Unquote a path as git prints it (`core.quotePath`): a path with a
 * non-ASCII byte, a control character, `"` or `\` comes in double quotes with
 * C-style escapes, and every non-ASCII byte as a 3-digit octal escape. The
 * escaped bytes are UTF-8, so they are decoded together, not one per char.
 * A path that is not quoted is returned as is.
 */
export function unquoteGitPath(raw: string): string {
  if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) return raw;
  const inner = raw.slice(1, -1);
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== '\\' || i + 1 >= inner.length) {
      bytes.push(...encoder.encode(ch));
      continue;
    }
    const octal = /^[0-7]{3}/.exec(inner.slice(i + 1, i + 4));
    const escaped = ESCAPES.get(inner[i + 1]);
    if (octal) {
      bytes.push(parseInt(octal[0], 8));
      i += 3;
    } else if (escaped !== undefined) {
      bytes.push(escaped);
      i += 1;
    } else {
      bytes.push(...encoder.encode(ch));
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}
