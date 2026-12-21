import type { ContextBreakdown } from '@funny/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';

import { TooltipProvider } from '@/components/ui/tooltip';

import { ContextBreakdownPanel } from './ContextBreakdownPanel';

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

const BREAKDOWN: ContextBreakdown = {
  model: 'claude-opus-5-6',
  totalTokens: 169_000,
  maxTokens: 400_000,
  percentage: 42,
  categories: [
    { id: 'system_prompt', name: 'System prompt', tokens: 6_300, kind: 'used' },
    { id: 'system_tools', name: 'System tools', tokens: 18_900, kind: 'used' },
    { id: 'mcp_tools', name: 'MCP tools', tokens: 43_300, kind: 'used' },
    { id: 'mcp_instructions', name: 'MCP server instructions', tokens: 2_700, kind: 'used' },
    { id: 'custom_agents', name: 'Custom agents', tokens: 2_300, kind: 'used' },
    { id: 'memory_files', name: 'Memory files', tokens: 39_300, kind: 'used' },
    { id: 'skills', name: 'Skills', tokens: 6_000, kind: 'used' },
    { id: 'messages', name: 'Messages', tokens: 50_200, kind: 'used' },
    { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 33_000, kind: 'buffer' },
    { id: 'free_space', name: 'Free space', tokens: 198_000, kind: 'free' },
    { id: 'mcp_tools_deferred', name: 'MCP tools (deferred)', tokens: 66_000, kind: 'deferred' },
    {
      id: 'system_tools_deferred',
      name: 'System tools (deferred)',
      tokens: 24_100,
      kind: 'deferred',
    },
  ],
  mcpServers: [
    { name: 'funny', tools: 30, tokens: 30_000 },
    { name: 'fallow', tools: 17, tokens: 13_300 },
  ],
  memoryFiles: [
    { path: '/repo/CLAUDE.md', type: 'Project', tokens: 31_000 },
    { path: '/home/me/.claude/CLAUDE.md', type: 'User', tokens: 8_300 },
  ],
  mcpTools: [
    { name: 'funny_run_checks', server: 'funny', tokens: 2_400, deferred: false },
    { name: 'funny_spawn_thread', server: 'funny', tokens: 1_900, deferred: false },
    { name: 'audit', server: 'fallow', tokens: 1_200, deferred: false },
    { name: 'browser_snapshot', server: 'funny_browser', tokens: 900, deferred: true },
    { name: 'device_act', server: 'funny_device', tokens: 700, deferred: true },
  ],
  skills: [
    { name: 'claude-api', source: 'built-in', tokens: 1_100 },
    { name: 'tdd', source: 'mattpocock-skills', tokens: 300 },
  ],
  agents: [{ name: 'Explore', source: 'built-in', tokens: 1_200 }],
  deferredSystemTools: [
    { name: 'WebFetch', tokens: 1_400 },
    { name: 'NotebookEdit', tokens: 900 },
  ],
  capturedAt: minutesAgo(12),
};

const meta = {
  title: 'Thread/ContextBreakdownPanel',
  component: ContextBreakdownPanel,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <TooltipProvider>
        <div className="bg-popover text-popover-foreground w-80 rounded-md border p-4">
          <Story />
        </div>
      </TooltipProvider>
    ),
  ],
} satisfies Meta<typeof ContextBreakdownPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** At the end of a turn: the snapshot is the whole picture. */
export const AtTurnEnd: Story = { args: { breakdown: BREAKDOWN, liveUsedTokens: 169_000 } };

/** Mid-turn: the context grew since the snapshot, shown as "Added since update". */
export const GrownSinceUpdate: Story = {
  args: { breakdown: BREAKDOWN, liveUsedTokens: 323_300 },
};

/** A snapshot saved before the per-tool lists were kept: MCP tools by server. */
export const OlderSnapshot: Story = {
  args: {
    breakdown: {
      ...BREAKDOWN,
      mcpTools: undefined,
      skills: undefined,
      agents: undefined,
      deferredSystemTools: undefined,
    },
  },
};
