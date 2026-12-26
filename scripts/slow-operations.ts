// The check of `.funny/automations/slow-operations.yaml`: what made somebody wait
// in the member's own funny in a week, from the spans and metrics in Abbacchio.
//
//   bun scripts/slow-operations.ts
//
// Three kinds of finding, the most frequent first:
//   slow-operation:<process>:<span>   the deepest span that took a second or more
//   frozen-process:<process>          the server or the runner answered nobody
//   frozen-screen:<view>:<handler>    the interface did not answer
//
// What is not funny's fault is left out: the moments when tests, type checks or
// builds ran on the machine (`calm-time.ts`), a computer that was suspended, and
// what is long by nature. The member's client is nearly always Vite's, several
// times slower than the compiled one, so its frames count from a second on.
// Fails when nothing was recorded: that is not "nothing is slow".

import { dayOf, daysAgo, jsonField, jsonText, queryAbbacchio } from './lib/abbacchio-query';
import { type CalmTime, calmTime } from './lib/calm-time';
import { publicRoute } from './lib/public-text';

const WINDOW_DAYS = 7;
const SLOW_MS = 1_000;
/** Longer than this, the computer was suspended or a stream stayed open. */
const SUSPENDED_SPAN_MS = 300_000;
const SUSPENDED_BLOCK_MS = 10_000;

const MIN_SLOW_RUNS = 20;
const MIN_SLOW_SHARE = 0.05;
/** One bad day is an incident, not a slow operation. */
const MIN_DAYS = 3;
/** A parent whose slow runs are this often one slow child is not the slow one. */
const EXPLAINED_SHARE = 0.7;

const MIN_BLOCKS = 5;
const PROCESS_BLOCK_MS = 500;
/** What a person notices, in a compiled client; and the same in Vite's. */
const COMPILED_FRAME_MS = 200;
const DEV_FRAME_MS = 1_000;

/** They wait for a model, or run commands that the project chose. */
const LONG_BY_NATURE = new Set([
  'agent.run',
  'thread.recap',
  'worktree.setup.step',
  'worktree.post_create',
]);

/** One span's name in a week; the counts of a database can come as text. */
export interface SpanStats {
  channel: string;
  name: string;
  runs: number | string;
  slow: number | string;
  mean_ms: number | string;
  worst_ms: number | string;
  days: number | string;
  last: number | string;
}

/** How many slow runs of `parent` were nearly all one child, by the child's name. */
export interface Explained {
  channel: string;
  parent: string;
  child: string;
  slow: number | string;
}

const keyOf = (channel: string, name: string) => `${channel}:${name}`;

/** The findings for the spans: a parent that only waits for a slow child is left out. */
export function operationFindings(
  spans: readonly SpanStats[],
  explained: readonly Explained[],
): string[] {
  const byChild = new Map<string, number>();
  const calledBy = new Map<string, string[]>();
  for (const { channel, parent, child, slow } of explained) {
    const key = keyOf(channel, parent);
    byChild.set(key, (byChild.get(key) ?? 0) + Number(slow));
    calledBy.set(child, [...(calledBy.get(child) ?? []), parent]);
  }
  return spans
    .values()
    .map((span) => ({ ...span, runs: Number(span.runs), slow: Number(span.slow) }))
    .filter(
      ({ channel, name, runs, slow, days }) =>
        !LONG_BY_NATURE.has(name) &&
        slow >= MIN_SLOW_RUNS &&
        slow / runs >= MIN_SLOW_SHARE &&
        Number(days) >= MIN_DAYS &&
        (byChild.get(keyOf(channel, name)) ?? 0) / slow < EXPLAINED_SHARE,
    )
    .toArray()
    .sort((a, b) => b.slow - a.slow || a.name.localeCompare(b.name))
    .map((span) =>
      JSON.stringify({
        id: `slow-operation:${span.channel}:${span.name}`,
        runs: span.runs,
        overOneSecond: span.slow,
        meanMs: Math.round(Number(span.mean_ms)),
        worstMs: Math.round(Number(span.worst_ms)),
        last: dayOf(Number(span.last)),
        makesWait: [...new Set(calledBy.get(span.name))]
          .filter((name) => !name.endsWith(' runner proxy'))
          .sort(),
      }),
    );
}

/** A moment in which a process, or the page, did nothing else. */
export interface Block {
  channel: string;
  /** Epoch milliseconds. */
  time: number | string;
  ms: number | string;
  view?: string | null;
  invoker?: string | null;
  src?: string | null;
  target?: string | null;
}

/** Vite serves the sources by their names; a compiled chunk has a hash in its own. */
const isCompiled = (src: string) => /-[\w-]{8}\.js$/.test(src);

/** What ran, without the ids of the element and the address of the page. */
function handlerOf(invoker: string): string {
  const handler = invoker.replace(/#[^.]*/, '');
  return /^https?:/.test(handler) ? 'loading a module' : handler;
}

/** The element clicked, without the id of what it shows. */
const targetOf = (target: string) =>
  publicRoute(target.replace(/[-_][\w-]*[\dA-Z][\w-]*$/, '-<id>'));

/** How many blocks of a process overlapped a span of that name. */
export interface Overlap {
  channel: string;
  name: string;
  blocks: number | string;
}

/** The findings for the blocks, one per process and one per way of freezing the screen. */
export function blockFindings(blocks: readonly Block[], overlaps: readonly Overlap[]): string[] {
  const counted = blocks
    .values()
    .map((block) => {
      const isScreen = block.channel === 'funny-client';
      const src = jsonText(block.src);
      return {
        id: isScreen
          ? `frozen-screen:${jsonText(block.view)}:${handlerOf(jsonText(block.invoker))}`
          : `frozen-process:${block.channel}`,
        limit: isScreen ? (isCompiled(src) ? COMPILED_FRAME_MS : DEV_FRAME_MS) : PROCESS_BLOCK_MS,
        ms: Number(block.ms),
        time: Number(block.time),
        isScreen,
        src,
        target: targetOf(jsonText(block.target)),
      };
    })
    .filter(({ ms, limit }) => ms >= limit && ms < SUSPENDED_BLOCK_MS)
    .toArray();
  return [...Map.groupBy(counted, ({ id }) => id)]
    .filter(([, all]) => {
      const days = new Set(all.map(({ time }) => dayOf(time)));
      return all.length >= MIN_BLOCKS && days.size >= MIN_DAYS;
    })
    .sort(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b))
    .map(([id, all]) => {
      const common = {
        id,
        times: all.length,
        worstMs: Math.round(Math.max(...all.map(({ ms }) => ms))),
        last: dayOf(Math.max(...all.map(({ time }) => time))),
      };
      if (!all[0]?.isScreen) {
        const during = overlaps
          .filter(({ channel, name }) => id.endsWith(`:${channel}`) && !LONG_BY_NATURE.has(name))
          .sort((a, b) => Number(b.blocks) - Number(a.blocks) || a.name.localeCompare(b.name))
          .slice(0, 5)
          .map(({ name, blocks: times }) => `${name} (${Number(times)})`);
        return JSON.stringify({ ...common, during });
      }
      const compiled = all.filter(({ src }) => isCompiled(src)).length;
      const targets = [...new Set(all.map(({ target }) => target).filter(Boolean))].sort();
      const sources = [
        ...new Set(all.filter(({ src }) => src && !isCompiled(src)).map(({ src }) => src)),
      ].sort();
      return JSON.stringify({
        ...common,
        inCompiledClient: compiled,
        targets: targets.slice(0, 5),
        sources: sources.slice(0, 5),
      });
    });
}

async function readSpans(since: number, calm: CalmTime): Promise<SpanStats[]> {
  return queryAbbacchio(
    `WITH ${calm.table}
     SELECT channel, name, COUNT(*) AS runs, AVG(duration_ms) AS mean_ms, MAX(duration_ms) AS worst_ms,
            SUM(CASE WHEN duration_ms >= ${SLOW_MS} THEN 1 ELSE 0 END) AS slow,
            COUNT(DISTINCT CASE WHEN duration_ms >= ${SLOW_MS} THEN CAST(start_time_ms / 86400000 AS INTEGER) END) AS days,
            MAX(CASE WHEN duration_ms >= ${SLOW_MS} THEN start_time_ms END) AS last
     FROM traces
     WHERE channel IN ('funny-server', 'funny-runtime') AND start_time_ms >= ${since}
       AND duration_ms < ${SUSPENDED_SPAN_MS} AND ${calm.during('end_time_ms')}
     GROUP BY channel, name`,
  );
}

async function readExplained(since: number, calm: CalmTime): Promise<Explained[]> {
  return queryAbbacchio(
    `WITH ${calm.table}
     SELECT p.channel AS channel, p.name AS parent, c.name AS child, COUNT(DISTINCT p.span_id) AS slow
     FROM traces p JOIN traces c ON c.trace_id = p.trace_id AND c.parent_span_id = p.span_id
     WHERE p.channel IN ('funny-server', 'funny-runtime') AND p.start_time_ms >= ${since}
       AND p.duration_ms >= ${SLOW_MS} AND p.duration_ms < ${SUSPENDED_SPAN_MS}
       AND c.duration_ms >= ${EXPLAINED_SHARE} * p.duration_ms
       AND ${calm.during('p.end_time_ms')}
     GROUP BY p.channel, p.name, c.name`,
  );
}

async function readBlocks(since: number, calm: CalmTime): Promise<Block[]> {
  return queryAbbacchio(
    `WITH ${calm.table}
     SELECT channel, time_unix_nano / 1000000 AS time, value AS ms,
            ${jsonField('attributes', 'view')} AS view, ${jsonField('attributes', 'invoker')} AS invoker,
            ${jsonField('attributes', 'src')} AS src, ${jsonField('attributes', 'target')} AS target
     FROM metrics
     WHERE time_unix_nano >= ${since}000000 AND value >= ${COMPILED_FRAME_MS}
       AND ((channel = 'funny-client' AND name = 'ui.long_frame')
         OR (channel IN ('funny-server', 'funny-runtime') AND name = 'process.event_loop.lag'))
       AND ${calm.during('time_unix_nano / 1000000')}`,
  );
}

async function readOverlaps(since: number, calm: CalmTime): Promise<Overlap[]> {
  return queryAbbacchio(
    `WITH ${calm.table}, blocks AS (
       SELECT channel, time_unix_nano / 1000000 AS ended, value AS took FROM metrics
       WHERE name = 'process.event_loop.lag' AND channel IN ('funny-server', 'funny-runtime')
         AND time_unix_nano >= ${since}000000
         AND value >= ${PROCESS_BLOCK_MS} AND value < ${SUSPENDED_BLOCK_MS}
         AND ${calm.during('time_unix_nano / 1000000')})
     SELECT t.channel AS channel, t.name AS name, COUNT(DISTINCT b.ended) AS blocks
     FROM blocks b JOIN traces t ON t.channel = b.channel
       AND t.start_time_ms <= b.ended AND t.end_time_ms >= b.ended - b.took
     WHERE t.start_time_ms >= ${since} AND t.duration_ms < ${SUSPENDED_SPAN_MS}
     GROUP BY t.channel, t.name`,
  );
}

if (import.meta.main) {
  const since = daysAgo(WINDOW_DAYS);
  const calm = await calmTime(since);
  const [spans, explained, blocks, overlaps] = await Promise.all([
    readSpans(since, calm),
    readExplained(since, calm),
    readBlocks(since, calm),
    readOverlaps(since, calm),
  ]);
  if (spans.length === 0) throw new Error('Abbacchio holds no span of funny to look at');
  for (const finding of [
    ...blockFindings(blocks, overlaps),
    ...operationFindings(spans, explained),
  ]) {
    console.log(finding);
  }
}
