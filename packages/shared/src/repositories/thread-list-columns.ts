/**
 * The `threads` columns a thread list reads: every column but the agent's
 * init info (its tool and slash-command name lists, JSON text that can run to
 * kilobytes per row, and its working directory), which only a thread's detail
 * shows.
 */

import { getTableColumns } from 'drizzle-orm';

import type * as sqliteSchema from '../db/schema.sqlite.js';

type ThreadsTable = typeof sqliteSchema.threads;

/** Columns a list leaves out. */
export const THREAD_LIST_OMITTED_COLUMNS = ['initTools', 'initSlashCommands', 'initCwd'] as const;

type OmittedColumn = (typeof THREAD_LIST_OMITTED_COLUMNS)[number];

/** The selection of a thread list row. */
export type ThreadListColumns = Omit<
  ReturnType<typeof getTableColumns<ThreadsTable>>,
  OmittedColumn
>;

/** A thread row as a list reads it. */
export type ThreadListRow = Omit<ThreadsTable['$inferSelect'], OmittedColumn>;

export function threadListColumns(threads: ThreadsTable): ThreadListColumns {
  const omitted: ReadonlySet<string> = new Set(THREAD_LIST_OMITTED_COLUMNS);
  // SAFETY: the entries are the table's own columns, less exactly the keys
  // ThreadListColumns omits.
  return Object.fromEntries(
    Object.entries(getTableColumns(threads)).filter(([name]) => !omitted.has(name)),
  ) as ThreadListColumns;
}
