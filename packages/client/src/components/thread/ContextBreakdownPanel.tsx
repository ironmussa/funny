import type { ContextBreakdown } from '@funny/shared';
import { ChevronRight } from 'lucide-react';

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { WithTooltip } from '@/components/ui/tooltip';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { ADDED_SINCE_UPDATE_ID, contextRows, type ContextRow } from '@/lib/context-breakdown-rows';
import { shortTimeAgo } from '@/lib/thread-utils';
import { cn } from '@/lib/utils';

/** Swatch per stable category id; unknown ids fall back by kind. */
const CATEGORY_COLOR = new Map(
  Object.entries({
    messages: 'bg-blue-500',
    mcp_tools: 'bg-orange-500',
    system_tools: 'bg-teal-500',
    memory_files: 'bg-amber-500',
    skills: 'bg-violet-500',
    custom_agents: 'bg-pink-500',
    [ADDED_SINCE_UPDATE_ID]: 'bg-indigo-500',
    system_prompt: 'bg-muted-foreground',
    mcp_instructions: 'bg-muted-foreground',
  }),
);

/** What a less obvious category holds, shown on hover; the obvious ones have no hint. */
const CATEGORY_HINT = new Map(
  Object.entries({
    mcp_instructions: 'Instructions the MCP servers give the agent.',
    memory_files: 'CLAUDE.md and other memory files loaded at the start.',
    skills: 'Name and description of each skill the agent can call.',
    custom_agents: 'Descriptions of the sub-agent types the agent can start.',
    [ADDED_SINCE_UPDATE_ID]:
      'Context the conversation gained after this breakdown was taken, at the end of the last turn.',
    autocompact_buffer: 'Kept free so the conversation can be compacted before the window fills.',
    compact_buffer: 'Kept free so the conversation can be compacted before the window fills.',
    mcp_tools_deferred:
      'MCP tools outside the window: the agent loads a schema with tool search when it needs it.',
    system_tools_deferred:
      'Built-in tools outside the window: the agent loads a schema with tool search when it needs it.',
  }),
);

function swatchClass(c: ContextRow): string {
  if (c.kind === 'free') return 'bg-muted';
  if (c.kind === 'deferred') return 'bg-muted-foreground/40';
  if (c.kind === 'buffer') return 'bg-muted-foreground/60';
  return (c.id && CATEGORY_COLOR.get(c.id)) || 'bg-muted-foreground';
}

/** The used percentage's color: red past 80 %, amber past 60 % (as the ring). */
function usedColor(percentage: number): string {
  if (percentage > 80) return 'text-status-error';
  if (percentage > 60) return 'text-status-warning';
  return 'text-foreground';
}

export const formatTokens = (n: number): string => {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
};

const pctOf = (tokens: number, max: number): string =>
  max > 0 ? `${((tokens / max) * 100).toFixed(1)}%` : '—';

const basename = (path: string): string => path.split(/[\\/]/).pop() || path;

function CategoryName({ row }: { row: ContextRow }) {
  const hint = row.id ? CATEGORY_HINT.get(row.id) : undefined;
  if (!hint) return <span className="min-w-0 flex-1 truncate">{row.name}</span>;
  return (
    <span className="min-w-0 flex-1 truncate">
      <WithTooltip label={hint} side="left">
        <span className="decoration-muted-foreground/60 cursor-help underline decoration-dotted underline-offset-2">
          {row.name}
        </span>
      </WithTooltip>
    </span>
  );
}

function CategoryRow({ row, maxTokens }: { row: ContextRow; maxTokens: number }) {
  const deferred = row.kind === 'deferred';
  return (
    <li
      data-testid={`context-breakdown-row-${row.id ?? row.name}`}
      className={cn('flex items-center gap-2', deferred && 'text-muted-foreground')}
    >
      <span className={cn('size-2 shrink-0 rounded-sm', swatchClass(row))} />
      <CategoryName row={row} />
      <span className={cn('tabular-nums', !deferred && 'text-muted-foreground')}>
        {formatTokens(row.tokens)}
      </span>
      <span className={cn('w-11 text-right tabular-nums', !deferred && 'text-muted-foreground')}>
        {deferred ? '—' : pctOf(row.tokens, maxTokens)}
      </span>
    </li>
  );
}

interface DetailRow {
  key: string;
  label: string;
  /** Shown after the label, muted (the server of an MCP tool, the source of a skill). */
  detail?: string;
  title?: string;
  tokens: number;
}

interface DetailListProps {
  testId: string;
  label: string;
  count: number;
  rows: DetailRow[];
}

function DetailList({ testId, label, count, rows }: DetailListProps) {
  if (rows.length === 0) return null;
  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <button
          type="button"
          data-testid={testId}
          className="group hover:text-foreground flex w-full items-center gap-1 py-0.5 text-left"
        >
          <ChevronRight className="size-3 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
          <span className="flex-1">{label}</span>
          <span className="tabular-nums">{count}</span>
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="max-h-40 overflow-y-auto pl-4">
          {rows.map((r) => (
            <WithTooltip key={r.key} label={r.title} variant="mono">
              <li className="flex gap-2 py-0.5">
                <span className="min-w-0 flex-1 truncate">
                  <span className="text-foreground/80">{r.label}</span>
                  {r.detail && <span className="text-muted-foreground/70"> · {r.detail}</span>}
                </span>
                <span className="tabular-nums">{formatTokens(r.tokens)}</span>
              </li>
            </WithTooltip>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** The dropdowns under the rows: what each category is made of. */
function DetailLists({ breakdown }: { breakdown: ContextBreakdown }) {
  const tools = breakdown.mcpTools ?? [];
  const loaded = tools.filter((t) => !t.deferred);
  const deferred = tools.filter((t) => t.deferred);
  const toolRow = (t: (typeof tools)[number]): DetailRow => ({
    key: `${t.server}/${t.name}`,
    label: t.name,
    detail: t.server,
    title: `mcp__${t.server}__${t.name}`,
    tokens: t.tokens,
  });
  const skills = breakdown.skills ?? [];
  const agents = breakdown.agents ?? [];
  const systemDeferred = breakdown.deferredSystemTools ?? [];

  return (
    <div className="text-muted-foreground mt-1.5 border-t pt-1">
      {breakdown.mcpTools ? (
        <DetailList
          testId="context-breakdown-mcp-toggle"
          label="MCP tools"
          count={loaded.length}
          rows={loaded.map(toolRow)}
        />
      ) : (
        // A snapshot from before the tools were kept one by one: per server.
        <DetailList
          testId="context-breakdown-mcp-toggle"
          label="MCP servers"
          count={breakdown.mcpServers.reduce((n, s) => n + s.tools, 0)}
          rows={breakdown.mcpServers.map((s) => ({
            key: s.name,
            label: s.name,
            detail: `${s.tools} tools`,
            tokens: s.tokens,
          }))}
        />
      )}
      <DetailList
        testId="context-breakdown-memory-toggle"
        label="Memory files"
        count={breakdown.memoryFiles.length}
        rows={breakdown.memoryFiles.map((f) => ({
          key: f.path,
          label: basename(f.path),
          detail: f.type,
          title: f.path,
          tokens: f.tokens,
        }))}
      />
      <DetailList
        testId="context-breakdown-skills-toggle"
        label="Skills"
        count={skills.length}
        rows={skills.map((s) => ({
          key: `${s.source}/${s.name}`,
          label: s.name,
          detail: s.source,
          tokens: s.tokens,
        }))}
      />
      <DetailList
        testId="context-breakdown-agents-toggle"
        label="Custom agents"
        count={agents.length}
        rows={agents.map((a) => ({
          key: `${a.source}/${a.name}`,
          label: a.name,
          detail: a.source,
          tokens: a.tokens,
        }))}
      />
      <DetailList
        testId="context-breakdown-mcp-deferred-toggle"
        label="MCP tools (deferred)"
        count={deferred.length}
        rows={deferred.map(toolRow)}
      />
      <DetailList
        testId="context-breakdown-system-deferred-toggle"
        label="System tools (deferred)"
        count={systemDeferred.length}
        rows={systemDeferred.map((t) => ({ key: t.name, label: t.name, tokens: t.tokens }))}
      />
    </div>
  );
}

/**
 * The `/context` breakdown: stacked bar, per-category rows largest first, and
 * dropdowns with the MCP tools, memory files, skills and agents behind them.
 * `liveUsedTokens` (the context in use now) adds what grew since the snapshot.
 */
export function ContextBreakdownPanel({
  breakdown,
  liveUsedTokens,
}: {
  breakdown: ContextBreakdown;
  liveUsedTokens?: number;
}) {
  const { maxTokens } = breakdown;
  const { rows, deferred, usedTokens, percentage } = contextRows(breakdown, liveUsedTokens);
  const barSegments = rows.filter((c) => c.kind !== 'free');
  const updated = shortTimeAgo(breakdown.capturedAt, useMinuteTick());

  return (
    <div data-testid="context-breakdown" className="mt-1.5 border-t pt-1.5">
      <div className="mb-1 flex justify-between">
        <span className={cn('font-medium', usedColor(percentage))}>{percentage}% used</span>
        <span className="text-muted-foreground tabular-nums">
          {formatTokens(usedTokens)} / {formatTokens(maxTokens)}
        </span>
      </div>
      <div className="bg-muted mb-1.5 flex h-2 w-full gap-px overflow-hidden rounded-full">
        {barSegments.map((c) => (
          <div
            key={c.id ?? c.name}
            className={cn(swatchClass(c), 'w-[var(--context-segment-width)] shrink-0')}
            style={{
              '--context-segment-width': maxTokens > 0 ? `${(c.tokens / maxTokens) * 100}%` : '0px',
            }}
          />
        ))}
      </div>
      <ul className="space-y-0.5">
        {rows.map((c) => (
          <CategoryRow key={c.id ?? c.name} row={c} maxTokens={maxTokens} />
        ))}
      </ul>
      {deferred.length > 0 && (
        <ul className="mt-1.5 space-y-0.5">
          {deferred.map((c) => (
            <CategoryRow key={c.id ?? c.name} row={c} maxTokens={maxTokens} />
          ))}
        </ul>
      )}
      <DetailLists breakdown={breakdown} />
      <p className="text-muted-foreground mt-1">
        {updated === 'now' ? 'Updated just now.' : `Updated ${updated} ago.`} Send a message to
        refresh.
      </p>
    </div>
  );
}
