/**
 * The Project › MCP server part of the settings index (`settings-index.ts`,
 * openspec `settings-filter`), in its own file to keep the index readable.
 * `scripts/fitness/check-settings-index.ts` reads this file too.
 */
import type { SettingsIndexEntry } from './settings-index';

export const MCP_SERVER_ENTRIES = [
  {
    id: 'mcp-server.installed',
    scope: 'project',
    page: 'mcp-server',
    kind: 'section',
    title: 'mcp.installedServers',
  },
  {
    id: 'mcp-server.other-sign-ins',
    scope: 'project',
    page: 'mcp-server',
    kind: 'section',
    title: 'mcp.otherSignIns',
    description: 'mcp.otherSignInsDescription',
  },
  {
    id: 'mcp-server.recommended',
    scope: 'project',
    page: 'mcp-server',
    kind: 'section',
    title: 'mcp.recommendedServers',
  },
] as const satisfies readonly SettingsIndexEntry[];
