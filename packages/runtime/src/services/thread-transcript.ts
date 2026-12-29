/**
 * How another thread's messages read as text, for `funny_read_thread`: the two
 * files of a snapshot (`thread-snapshot.ts`) and one page of its answer. Pure.
 */
import { isRunnerPromptAuthor } from '@funny/shared';
import { parseReferencedFiles } from '@funny/shared/attachments';
import { z } from 'zod';

/** Characters kept of one message's text in a page. */
const MAX_PAGE_MESSAGE_CHARS = 4_000;
/** Characters kept of one tool call's input in a page. */
const MAX_PAGE_TOOL_INPUT_CHARS = 300;

/** A message of a page, as far as it is shown (the page crosses the data channel). */
const pageMessageSchema = z.object({
  id: z.string(),
  role: z.string(),
  content: z.string().nullish(),
  author: z.string().nullish(),
  timestamp: z.string(),
  images: z.array(z.unknown()).nullish().catch(undefined),
  toolCalls: z
    .array(
      z.object({ name: z.string(), input: z.string().nullish(), output: z.string().nullish() }),
    )
    .nullish()
    .catch(undefined),
});
export const pageMessagesSchema = z.array(pageMessageSchema).catch([]);
export type PageMessage = z.infer<typeof pageMessageSchema>;

export function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return kb < 1024 ? `${kb.toFixed(1)} KB` : `${(kb / 1024).toFixed(1)} MB`;
}

export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}… [${text.length - max} more characters]` : text;
}

/** The start of `text` in at most `max` bytes, never half a character. */
export function firstBytes(text: string, max: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= max) return text;
  let end = max;
  // A byte 10xxxxxx continues the character before it.
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString('utf8');
}

function textOf(message: PageMessage): string {
  return (message.content ?? '').trim();
}

/** What the user first asked, without attachments; null for a message that is no request. */
export function requestText(message: PageMessage): string | null {
  // The runner's own prompts (resume, continue) are stored as the user's.
  if (message.role !== 'user' || isRunnerPromptAuthor(message.author)) return null;
  const text = textOf(message);
  return parseReferencedFiles(text).body.trim() || text || null;
}

/** What the agent said, or null for a message with tool calls only. */
export function answerText(message: PageMessage): string | null {
  return message.role === 'assistant' ? textOf(message) || null : null;
}

function describeSender(message: PageMessage): string {
  const who = message.author ? `${message.role} (${message.author})` : message.role;
  return `[${message.timestamp}] ${who} — msg ${message.id}`;
}

/** One message's text in the files, under a heading `grep '^=== '` lists. */
function describeWhole(message: PageMessage): string {
  const images = message.images?.length ?? 0;
  return [
    `=== ${describeSender(message)}`,
    textOf(message),
    images > 0 ? `(${images} image${images === 1 ? '' : 's'} attached)` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** One message in `full.md`: its text, and each tool call with its input and output. */
export function describeWithCalls(message: PageMessage): string {
  const calls = (message.toolCalls ?? []).map(
    (call) =>
      `--- tool ${call.name}\ninput: ${call.input ?? ''}\noutput:${
        call.output ? `\n${call.output}` : ' (none recorded)'
      }`,
  );
  return `${[describeWhole(message), ...calls].join('\n')}\n\n`;
}

/** `messages.md`: every message with something to read, the tool calls between them as counts. */
export class MessagesOnly {
  private readonly pending = new Map<string, number>();

  /** The text to append for `message`: empty while an agent only calls tools. */
  add(message: PageMessage): string {
    const readable = textOf(message) !== '' || (message.images?.length ?? 0) > 0;
    const text = readable ? `${this.flush()}${describeWhole(message)}\n\n` : '';
    for (const call of message.toolCalls ?? []) {
      this.pending.set(call.name, (this.pending.get(call.name) ?? 0) + 1);
    }
    return text;
  }

  /** The counts not written yet ("14 Bash, 2 Read"), most used first. */
  flush(): string {
    if (this.pending.size === 0) return '';
    const counts = [...this.pending].sort((a, b) => b[1] - a[1]);
    this.pending.clear();
    return `(tools: ${counts.map(([name, count]) => `${count} ${name}`).join(', ')})\n\n`;
  }
}

function describeInPage(message: PageMessage): string {
  const lines = [describeSender(message)];
  const text = textOf(message);
  if (text) lines.push(truncate(text, MAX_PAGE_MESSAGE_CHARS));
  for (const call of message.toolCalls ?? []) {
    lines.push(`  ↳ tool ${call.name} ${truncate(call.input ?? '', MAX_PAGE_TOOL_INPUT_CHARS)}`);
  }
  return lines.join('\n');
}

const SEPARATOR = '\n\n';
const CUT_NOTE = '… [message cut to fit the page]';

export interface TranscriptPage {
  text: string;
  /** The messages in it, oldest first: the newest of those given that fit. */
  shown: PageMessage[];
}

/** The newest of `messages` (oldest first) that fit in `maxBytes`; always at least one. */
export function transcriptPage(messages: PageMessage[], maxBytes: number): TranscriptPage {
  const blocks: string[] = [];
  let used = 0;
  let start = messages.length;
  while (start > 0) {
    const block = describeInPage(messages[start - 1]);
    const size = byteLength(block) + SEPARATOR.length;
    if (used + size > maxBytes) break;
    blocks.unshift(block);
    used += size;
    start--;
  }
  if (blocks.length === 0 && messages.length > 0) {
    const last = messages[messages.length - 1];
    const cut = firstBytes(describeInPage(last), maxBytes - byteLength(CUT_NOTE));
    return { text: cut + CUT_NOTE, shown: [last] };
  }
  // The cursor is a timestamp, exclusive: messages written in the same instant
  // stay on one page, or the next one would skip those left out.
  const omitted = start > 0 ? messages[start - 1].timestamp : null;
  const whole = messages.findIndex((m, i) => i >= start && m.timestamp !== omitted);
  const from = whole === -1 ? start : whole;
  return { text: blocks.slice(from - start).join(SEPARATOR), shown: messages.slice(from) };
}
