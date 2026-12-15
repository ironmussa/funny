import type { McpServer } from '@funny/shared';

/** A server offered in the "recommended" list of the MCP settings. */
interface RecommendedMcpServer extends Pick<
  McpServer,
  'name' | 'type' | 'url' | 'command' | 'args'
> {
  description: string;
}

/**
 * Recommended MCP servers list.
 */
export const RECOMMENDED_SERVERS: RecommendedMcpServer[] = [
  {
    name: 'github',
    description: 'GitHub repos, PRs, issues, and code reviews',
    type: 'http',
    url: 'https://api.githubcopilot.com/mcp/',
  },
  {
    name: 'filesystem',
    description: 'Secure file system operations with configurable access',
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem'],
  },
  {
    name: 'fetch',
    description: 'Fetch and process web content from URLs',
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-fetch'],
  },
  {
    name: 'memory',
    description: 'Persistent knowledge graph for long-term memory',
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-memory'],
  },
  {
    name: 'postgres',
    description: 'Query and manage PostgreSQL databases',
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-postgres'],
  },
  {
    name: 'neon',
    description: 'Create and manage Neon Postgres databases and projects',
    type: 'http',
    url: 'https://mcp.neon.tech/mcp',
  },
  {
    name: 'sequential-thinking',
    description: 'Dynamic problem solving with step-by-step reasoning',
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-sequential-thinking'],
  },
  {
    name: 'playwright',
    description: 'Browser automation and testing with Playwright',
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest'],
  },
  {
    name: 'sentry',
    description: 'Error monitoring and debugging via Sentry',
    type: 'http',
    url: 'https://mcp.sentry.dev/sse',
  },
  {
    name: 'linear',
    description: 'Linear issues, projects, and team workflows',
    type: 'http',
    url: 'https://mcp.linear.app/mcp',
  },
  {
    name: 'cloudflare',
    description: 'Manage Cloudflare Workers, DNS, R2, and other Cloudflare services',
    type: 'http',
    url: 'https://mcp.cloudflare.com/mcp',
  },
  {
    name: 'slack',
    description: 'Team communication and Slack workspace access',
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@anthropic/mcp-server-slack'],
  },
  {
    name: 'brave-search',
    description: 'Web search powered by Brave Search API',
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@anthropic/mcp-server-brave-search'],
  },
];
