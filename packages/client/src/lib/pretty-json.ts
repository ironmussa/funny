import { Result } from 'neverthrow';

const JSON_FENCE_LANGUAGES = new Set(['', 'json', 'jsonc']);

const reindent = Result.fromThrowable(
  (text: string): string => JSON.stringify(JSON.parse(text), null, 2),
  () => null,
);

const BARE_JSON_OBJECT_START_RE = /^(?:\[\s*)?\{\s*"[^"\n]+"\s*:/;
const MALFORMED_BARE_JSON_MIN_LENGTH = 200;

function hasBalancedJsonEnds(text: string): boolean {
  const first = text[0];
  const last = text[text.length - 1];
  return (first === '{' && last === '}') || (first === '[' && last === ']');
}

function tryReindentStructuredJson(text: string): string | null {
  const pretty = reindent(text).unwrapOr(null);
  if (!pretty || pretty === '{}' || pretty === '[]') return null;
  // A 3-line indented array holds only a single scalar or empty container (e.g. `[1]`).
  if (text[0] === '[' && pretty.split('\n').length <= 3) return null;
  return pretty;
}

function formatStructuredJson(text: string): string | null {
  const balancedEnds = hasBalancedJsonEnds(text);
  if (balancedEnds) {
    const pretty = tryReindentStructuredJson(text);
    if (pretty) return pretty;
  }
  // Malformed or still-streaming bare JSON object/array (e.g. an unbalanced
  // brace inside a large payload): keep it in a scrollable json fence instead
  // of letting it spill into prose and get linkified.
  const isBarePayload =
    BARE_JSON_OBJECT_START_RE.test(text) &&
    (balancedEnds || text.length >= MALFORMED_BARE_JSON_MIN_LENGTH);
  return isBarePayload ? text : null;
}

/**
 * Wraps pretty-printed JSON in a `json` markdown fence, using enough backticks
 * that any triple-backtick sequence inside JSON string values cannot close it.
 */
export function jsonCodeFence(pretty: string): string {
  let maxTicks = 2;
  for (const match of pretty.matchAll(/`+/g)) {
    if (match[0].length > maxTicks) maxTicks = match[0].length;
  }
  const fence = '`'.repeat(maxTicks + 1);
  return `${fence}json\n${pretty}\n${fence}`;
}

/**
 * Indents a fenced block that holds JSON written on one line, so a long
 * object (an agent's structured decision, a payload) reads as JSON instead of
 * one line that scrolls sideways. Returns `null` when the block is left as it
 * is: another language, already on several lines (the author's layout wins),
 * not an object or array, or not valid JSON (e.g. still streaming).
 */
export function prettyJsonFence(language: string, source: string): string | null {
  if (!JSON_FENCE_LANGUAGES.has(language.trim().toLowerCase())) return null;
  const text = source.trim();
  if (text.includes('\n')) return null;
  const first = text[0];
  if (first !== '{' && first !== '[') return null;
  return reindent(text).unwrapOr(null);
}

function fenceBareJsonLines(block: string): string {
  const lines = block.split('\n');
  let changed = false;
  for (let i = 0; i < lines.length; i++) {
    const pretty = formatStructuredJson(lines[i].trim());
    if (!pretty) continue;
    lines[i] = jsonCodeFence(pretty);
    changed = true;
  }
  return changed ? lines.join('\n') : block;
}

function fenceBareJsonParagraph(block: string): string {
  if (!block) return block;
  const pretty = formatStructuredJson(block.trim());
  if (pretty) {
    const leading = /^\s*/.exec(block)?.[0] ?? '';
    const trailing = /\s*$/.exec(block)?.[0] ?? '';
    return `${leading}${jsonCodeFence(pretty)}${trailing}`;
  }
  return block.includes('\n') ? fenceBareJsonLines(block) : block;
}

/**
 * Wraps bare (unfenced) JSON objects/arrays in prose as indented `json` code
 * fences so agent structured outputs render as syntax-highlighted, scrollable
 * code blocks instead of raw prose paragraphs. Must only be called on text
 * outside existing markdown code fences.
 */
export function fenceBareJsonBlocks(markdown: string): string {
  if (!markdown.includes('{') && !markdown.includes('[')) return markdown;

  const parts = markdown.split(/(\n[ \t]*\n+)/);
  let changed = false;
  for (let i = 0; i < parts.length; i += 2) {
    const next = fenceBareJsonParagraph(parts[i]);
    if (next !== parts[i]) {
      parts[i] = next;
      changed = true;
    }
  }
  return changed ? parts.join('') : markdown;
}
