/**
 * The folded copy of a message's content that thread search matches against
 * (`message_search_text`). Written with every message write, so a
 * case-insensitive search is one `LIKE` on it.
 */

import { sql } from 'drizzle-orm';

import { normalizeSearchText } from '../../lib/text-search.js';
import type { RepoDeps } from '../deps.js';

/** Rows per INSERT, well under SQLite's bound-parameter limit. */
const INSERT_CHUNK = 200;

/** One message's search row: its content folded as every search folds a query. */
function searchTextRow(messageId: string, content: string) {
  return { messageId, text: normalizeSearchText(content) };
}

/**
 * Write the search rows of these messages, replacing any they had. `db` may be
 * a transaction, so a copy writes them with the messages it copies. A message
 * without a row is still found, through the slower content scan.
 */
export async function writeMessageSearchText(
  deps: RepoDeps,
  messages: ReadonlyArray<{ id: string; content: string }>,
  db: Pick<RepoDeps['db'], 'insert'> = deps.db,
): Promise<void> {
  const { schema, dbRun } = deps;
  const table = schema.messageSearchText;
  for (let i = 0; i < messages.length; i += INSERT_CHUNK) {
    const rows = messages
      .slice(i, i + INSERT_CHUNK)
      .map((message) => searchTextRow(message.id, message.content));
    await dbRun(
      db
        .insert(table)
        .values(rows)
        .onConflictDoUpdate({ target: table.messageId, set: { text: sql`excluded.text` } }),
    );
  }
}
