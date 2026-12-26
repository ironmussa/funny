/**
 * @domain subdomain: Extensions
 * @domain subdomain-type: generic
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: ClaudeBinary
 *
 * Manages MCP servers via the Claude CLI.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { execute, ProcessExecutionError } from '@funny/core/git';
import type { AgentProvider, McpServer, McpServerType } from '@funny/shared';
import { processError, internal, type DomainError } from '@funny/shared/errors';
import { okAsync, ResultAsync } from 'neverthrow';

import { log } from '../lib/logger.js';
import { claudeBinaryPath } from '../utils/claude-executable.js';
import { claudeConfigJsonPath, claudeProfileEnv } from '../utils/claude-profile-paths.js';
import { runClaudeMcpList } from './claude-mcp-list.js';
import {
  cachedMcpList,
  invalidateMcpListCache,
  lastMcpList,
  mcpListCacheKey,
} from './mcp-list-cache.js';

function getCodexBinaryPath(): string {
  return process.env.CODEX_BINARY_PATH || process.env.CODEX_BIN || 'codex';
}

/** Shape of per-project settings in ~/.claude.json */
interface ClaudeProjectSettings {
  mcpServers?: Record<string, ClaudeMcpServerEntry>;
  enabledMcpjsonServers?: string[];
  disabledMcpjsonServers?: string[];
  /** Claude CLI's native list for disabled user-scoped servers (per project) */
  disabledMcpServers?: string[];
}

interface ClaudeMcpServerEntry {
  type?: string;
  url?: string;
  command?: string;
  args?: string[];
  headers?: Record<string, string>;
  env?: Record<string, string>;
}

/**
 * The fields of ~/.claude.json read here. The file has many more; they stay in
 * the parsed object and are written back unchanged.
 */
interface ClaudeConfig {
  /** Global user-scoped MCP servers (`claude mcp add` without --scope project) */
  mcpServers?: Record<string, ClaudeMcpServerEntry>;
  /** Global disabled user-scoped MCP servers */
  disabledMcpServers?: string[];
  projects?: Record<string, ClaudeProjectSettings>;
}

/** Plugin and Claude.ai connector servers cannot be toggled via ~/.claude.json */
export function isExternallyManagedMcpServer(name: string): boolean {
  return (
    name.startsWith('plugin:') || name.startsWith('claude_ai_') || name.startsWith('claude.ai')
  );
}

function mergeUserMcpServers(config: ClaudeConfig, settings: ClaudeProjectSettings) {
  return { ...(config.mcpServers ?? {}), ...(settings.mcpServers ?? {}) };
}

function getDisabledUserMcpNames(
  config: ClaudeConfig,
  settings: ClaudeProjectSettings,
): Set<string> {
  return new Set([...(settings.disabledMcpServers ?? []), ...(config.disabledMcpServers ?? [])]);
}

interface ClaudeProfileOptions {
  claudeConfigDir?: string;
}

async function readClaudeConfig(options: ClaudeProfileOptions = {}): Promise<ClaudeConfig> {
  try {
    const raw = await readFile(claudeConfigJsonPath(options.claudeConfigDir), 'utf-8');
    // SAFETY: ~/.claude.json is written by the Claude CLI (and by writeClaudeConfig
    // with the object read here). Every field ClaudeConfig names is optional and
    // read with `?? ` defaults; the rest is kept as-is and written back unchanged.
    return JSON.parse(raw) as ClaudeConfig;
  } catch {
    return {};
  }
}

async function writeClaudeConfig(
  config: ClaudeConfig,
  options: ClaudeProfileOptions = {},
): Promise<void> {
  await writeFile(
    claudeConfigJsonPath(options.claudeConfigDir),
    JSON.stringify(config, null, 2),
    'utf-8',
  );
}

/**
 * The key the Claude CLI files a project under in `.claude.json`: the absolute
 * path, with '/' separators on Windows too (`C:/Users/me/repo`).
 */
function claudeProjectKey(projectPath: string): string {
  const resolved = resolve(projectPath);
  return process.platform === 'win32' ? resolved.replaceAll('\\', '/') : resolved;
}

function getProjectSettings(config: ClaudeConfig, projectPath: string): ClaudeProjectSettings {
  const projects = config.projects;
  return (
    (projects?.[claudeProjectKey(projectPath)] ??
      projects?.[resolve(projectPath)] ??
      projects?.[projectPath]) ||
    {}
  );
}

function ensureProjectSettings(config: ClaudeConfig, projectPath: string): ClaudeProjectSettings {
  const key = claudeProjectKey(projectPath);
  if (!config.projects) config.projects = {};
  if (!config.projects[key]) config.projects[key] = {};
  return config.projects[key]!;
}

/**
 * Take the `Authorization` header an older sign-in wrote off a server of this
 * project: funny adds a fresh one to each request now. Only the project's own
 * entry in the member's file is changed, for that address: a header of all
 * projects is the member's, and the others still need it. The other headers
 * stay. Returns how to put it back; null when there was none.
 */
export async function removeStoredAuthorization(opts: {
  name: string;
  url: string;
  projectPath: string;
  claudeConfigDir?: string;
}): Promise<(() => Promise<void>) | null> {
  const change = async (
    headersOf: (entry: ClaudeMcpServerEntry) => ClaudeMcpServerEntry['headers'],
  ) => {
    const config = await readClaudeConfig(opts);
    const entry = getProjectSettings(config, opts.projectPath).mcpServers?.[opts.name];
    if (!entry || entry.url !== opts.url) return;
    entry.headers = headersOf(entry);
    await writeClaudeConfig(config, opts);
    invalidateMcpListCache(opts.projectPath);
  };
  const settings = getProjectSettings(await readClaudeConfig(opts), opts.projectPath);
  const entry = settings.mcpServers?.[opts.name];
  if (!entry?.headers || entry.url !== opts.url) return null;
  const before = entry.headers;
  const kept = Object.entries(before).filter(([name]) => name.toLowerCase() !== 'authorization');
  if (kept.length === Object.keys(before).length) return null;
  await change(() => (kept.length > 0 ? Object.fromEntries(kept) : undefined));
  return () => change(() => before);
}

/** Read .mcp.json from the project root */
async function readMcpJson(projectPath: string): Promise<
  Record<
    string,
    {
      type?: string;
      url?: string;
      command?: string;
      args?: string[];
      headers?: Record<string, string>;
      env?: Record<string, string>;
    }
  >
> {
  try {
    const raw = await readFile(join(projectPath, '.mcp.json'), 'utf-8');
    const parsed = JSON.parse(raw);
    return parsed?.mcpServers ?? {};
  } catch {
    return {};
  }
}

/**
 * The MCP servers a project's config files declare (`~/.claude.json` user and
 * per-project scope, `.mcp.json`) and the names disabled for that project.
 */
async function readMcpConfigFiles(projectPath: string, options: ClaudeProfileOptions) {
  const [config, mcpJson] = await Promise.all([
    readClaudeConfig(options),
    readMcpJson(projectPath),
  ]);
  const settings = getProjectSettings(config, projectPath);
  return {
    mcpJson,
    disabledProjectNames: new Set(settings.disabledMcpjsonServers ?? []),
    disabledUserNames: getDisabledUserMcpNames(config, settings),
    userServers: mergeUserMcpServers(config, settings),
  };
}

/**
 * List MCP servers configured for a project.
 * Merges CLI output with config files to include disabled servers.
 */
export function listMcpServers(
  projectPath: string,
  provider: AgentProvider = 'claude',
  options: ClaudeProfileOptions = {},
): ResultAsync<McpServer[], DomainError> {
  if (provider !== 'codex' && provider !== 'claude') {
    return ResultAsync.fromSafePromise(Promise.resolve([]));
  }
  const load = () =>
    provider === 'codex'
      ? listCodexMcpServers(projectPath)
      : listClaudeMcpServers(projectPath, options);
  return cachedMcpList(mcpListCacheKey(projectPath, provider, options.claudeConfigDir), load);
}

/**
 * What is known about a project's MCP servers without asking the provider's
 * CLI, which connects to every server first (1.5-2.4 s): the last list, else
 * the ones in Claude's config files. `provisional` says {@link listMcpServers}
 * may answer something else (a server's status, plugin and claude.ai servers).
 */
export function listKnownMcpServers(
  projectPath: string,
  provider: AgentProvider = 'claude',
  options: ClaudeProfileOptions = {},
): ResultAsync<{ servers: McpServer[]; provisional: boolean }, DomainError> {
  const last = lastMcpList(mcpListCacheKey(projectPath, provider, options.claudeConfigDir));
  if (last) return okAsync({ servers: last.servers, provisional: !last.fresh });
  if (provider === 'claude') {
    return listConfiguredClaudeMcpServers(projectPath, options).map((servers) => ({
      servers,
      provisional: true,
    }));
  }
  // Codex has no file reader here; any other provider lists none (`listMcpServers`).
  return okAsync({ servers: [], provisional: provider === 'codex' });
}

function listClaudeMcpServers(
  projectPath: string,
  options: ClaudeProfileOptions = {},
): ResultAsync<McpServer[], DomainError> {
  const binary = claudeBinaryPath();

  return ResultAsync.fromPromise(
    (async () => {
      try {
        // Get active servers from CLI; without it, the config files still say
        // which servers exist (plugin and claude.ai servers are then missing).
        const output = await runClaudeMcpList(binary, projectPath, options.claudeConfigDir);
        if (output === null) return await readConfiguredClaudeServers(projectPath, options);
        let activeServers: McpServer[] = [];

        if (output && !output.includes('No MCP servers configured')) {
          activeServers = parseMcpListOutput(output);
        }

        // Read config files to find disabled servers and annotate sources
        const files = await readMcpConfigFiles(projectPath, options);
        const activeNames = new Set(activeServers.map((s) => s.name));
        for (const server of activeServers) annotateActiveServer(server, files);
        // Add disabled .mcp.json and user-scoped servers not in CLI output
        appendDisabledServers(activeServers, activeNames, files, 'project');
        appendDisabledServers(activeServers, activeNames, files, 'user');

        return activeServers;
      } catch (e) {
        log.error('Failed to list MCP servers', { namespace: 'mcp-service', error: e });
        return [];
      }
    })(),
    (error) => internal(String(error)),
  );
}

type McpConfigFiles = Awaited<ReturnType<typeof readMcpConfigFiles>>;

/**
 * Annotates a server the CLI lists with its source, disabled state and config
 * fields (headers/env are not in the CLI text output, so they come from config).
 */
function annotateActiveServer(server: McpServer, files: McpConfigFiles): void {
  server.provider = 'claude';
  if (isExternallyManagedMcpServer(server.name)) server.toggleable = false;
  if (server.name in files.mcpJson) applyConfiguredFields(server, files, 'project');
  else if (server.name in files.userServers) applyConfiguredFields(server, files, 'user');
}

/** One scope's configured servers and the names disabled in it. */
function scopeConfig(files: McpConfigFiles, source: 'user' | 'project') {
  if (source === 'project') return { configs: files.mcpJson, disabled: files.disabledProjectNames };
  return { configs: files.userServers, disabled: files.disabledUserNames };
}

function applyConfiguredFields(
  server: McpServer,
  files: McpConfigFiles,
  source: 'user' | 'project',
): void {
  const { configs, disabled } = scopeConfig(files, source);
  const cfg = configs[server.name];
  server.source = source;
  if (disabled.has(server.name)) server.disabled = true;
  if (cfg.headers) server.headers = cfg.headers;
  if (cfg.env) server.env = cfg.env;
}

/** Adds the disabled servers of one scope that the CLI output does not list. */
function appendDisabledServers(
  servers: McpServer[],
  activeNames: Set<string>,
  files: McpConfigFiles,
  source: 'user' | 'project',
): void {
  const { configs, disabled } = scopeConfig(files, source);
  for (const name of disabled) {
    if (activeNames.has(name)) continue;
    const cfg = configs[name];
    if (cfg) servers.push(configuredServer(name, cfg, source, true));
  }
}

/** A server as written in `~/.claude.json` or `.mcp.json`. */
function configuredServer(
  name: string,
  cfg: ClaudeMcpServerEntry,
  source: 'user' | 'project',
  disabled: boolean,
): McpServer {
  // SAFETY: unchecked. `type` comes from a user-edited ~/.claude.json or .mcp.json,
  // where the Claude CLI writes `stdio`, `http` or `sse`; any other value is passed
  // through to the client as written and handled below like stdio.
  const type = (cfg.type?.toLowerCase() ?? 'stdio') as McpServerType;
  const server: McpServer = { name, provider: 'claude', type, source };
  if (disabled) server.disabled = true;
  if (type === 'http' || type === 'sse') {
    server.url = cfg.url;
  } else {
    server.command = cfg.command;
    server.args = cfg.args;
  }
  if (cfg.headers) server.headers = cfg.headers;
  if (cfg.env) server.env = cfg.env;
  return server;
}

/**
 * The Claude MCP servers configured for a project, read from `~/.claude.json`
 * (user and per-project scope) and the project's `.mcp.json` only.
 *
 * Unlike {@link listMcpServers} it does not run `claude mcp list`, which
 * connects to every server to report its status (2–4 s). Agent startup uses
 * this: a server that needs sign-in still loads (the CLI marks it
 * `needs-auth` without waiting), so the status is not needed there. Plugin
 * servers and claude.ai connectors are not in these files; the CLI loads them
 * itself.
 */
export function listConfiguredClaudeMcpServers(
  projectPath: string,
  options: ClaudeProfileOptions = {},
): ResultAsync<McpServer[], DomainError> {
  return ResultAsync.fromPromise(readConfiguredClaudeServers(projectPath, options), (error) =>
    internal(String(error)),
  );
}

async function readConfiguredClaudeServers(
  projectPath: string,
  options: ClaudeProfileOptions,
): Promise<McpServer[]> {
  const { mcpJson, disabledProjectNames, disabledUserNames, userServers } =
    await readMcpConfigFiles(projectPath, options);

  const servers = new Map<string, McpServer>();
  for (const [name, cfg] of Object.entries(userServers)) {
    servers.set(name, configuredServer(name, cfg, 'user', disabledUserNames.has(name)));
  }
  // `.mcp.json` wins on a name clash, as in `listMcpServers`.
  for (const [name, cfg] of Object.entries(mcpJson)) {
    servers.set(name, configuredServer(name, cfg, 'project', disabledProjectNames.has(name)));
  }
  return [...servers.values()];
}

function listCodexMcpServers(projectPath: string): ResultAsync<McpServer[], DomainError> {
  const binary = getCodexBinaryPath();

  return ResultAsync.fromPromise(
    (async () => {
      try {
        const result = await execute(binary, ['mcp', 'list'], {
          cwd: projectPath,
          reject: false,
          timeout: 15_000,
        });

        const output = result.stdout.trim();
        if (!output || output.includes('No MCP servers configured')) return [];

        const summaries = parseCodexMcpListOutput(output);
        const detailed = await Promise.all(
          summaries.map(async (server) => {
            try {
              const getResult = await execute(binary, ['mcp', 'get', server.name], {
                cwd: projectPath,
                reject: false,
                timeout: 15_000,
              });
              if (!getResult.stdout.trim()) return server;
              const parsed = parseCodexMcpGetOutput(server.name, getResult.stdout);
              return {
                ...server,
                ...parsed,
                disabled: server.disabled || parsed.disabled ? true : undefined,
                status:
                  server.status === 'needs_auth' || server.status === 'error'
                    ? server.status
                    : (parsed.status ?? server.status),
              };
            } catch {
              return server;
            }
          }),
        );

        return detailed;
      } catch (e) {
        log.error('Failed to list Codex MCP servers', { namespace: 'mcp-service', error: e });
        return [];
      }
    })(),
    (error) => internal(String(error)),
  );
}

function codexTransportToMcpType(transport: string | undefined): McpServerType {
  const normalized = transport?.trim().toLowerCase();
  if (normalized === 'streamable_http' || normalized === 'http') return 'http';
  if (normalized === 'sse') return 'sse';
  return 'stdio';
}

/** A command line split into the program and its arguments. */
interface SplitCommand {
  command?: string;
  args?: string[];
}

function splitCommand(value: string | undefined): SplitCommand {
  if (!value) return {};
  const parts = value.split(/\s+/).filter(Boolean);
  return { command: parts[0], args: parts.slice(1) };
}

function parseCodexArgs(value: string | undefined): string[] | undefined {
  if (!value || value === '-') return undefined;
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch {
    // Fall through to whitespace parsing.
  }
  return value.split(/\s+/).filter(Boolean);
}

export function parseCodexMcpListOutput(output: string): McpServer[] {
  const servers: McpServer[] = [];
  const lines = output.split('\n').filter((l) => l.trim());

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('Name ')) continue;

    const parts = trimmed.split(/\s{2,}/).map((p) => p.trim());
    if (parts.length === 0) continue;

    const name = parts[0];
    const statusIndex = parts.findIndex((p) => p === 'enabled' || p === 'disabled');
    const enabledState = statusIndex >= 0 ? parts[statusIndex] : undefined;
    const authState =
      statusIndex >= 0
        ? parts
            .slice(statusIndex + 1)
            .join(' ')
            .trim()
            .toLowerCase()
        : '';
    const valueParts = statusIndex >= 0 ? parts.slice(1, statusIndex) : parts.slice(1);
    const url = valueParts.find((p) => /^https?:\/\//.test(p));
    const needsAuth =
      authState.includes('not logged in') ||
      authState.includes('needs auth') ||
      authState.includes('authentication required') ||
      authState.includes('oauth authorization required');

    servers.push({
      name,
      provider: 'codex',
      type: url ? 'http' : 'stdio',
      url,
      disabled: enabledState === 'disabled' ? true : undefined,
      status: needsAuth ? 'needs_auth' : enabledState === 'enabled' ? 'ok' : undefined,
      source: 'user',
      toggleable: false,
    });
  }

  return servers;
}

export function parseCodexMcpGetOutput(name: string, output: string): McpServer {
  const fields: Record<string, string> = {};
  for (const line of output.split('\n')) {
    const match = line.match(/^\s+([a-zA-Z_][a-zA-Z0-9_]*):\s*(.*)$/);
    if (match) fields[match[1]] = match[2].trim();
  }

  const type = codexTransportToMcpType(fields.transport);
  const server: McpServer = {
    name,
    provider: 'codex',
    type,
    disabled: fields.enabled === 'false' ? true : undefined,
    status: fields.enabled === 'true' ? 'ok' : undefined,
    source: 'user',
    toggleable: false,
  };

  if (type === 'http' || type === 'sse') {
    if (fields.url && fields.url !== '-') server.url = fields.url;
  } else {
    const commandParts = splitCommand(fields.command);
    server.command = commandParts.command;
    server.args = parseCodexArgs(fields.args) ?? commandParts.args;
  }

  return server;
}

/**
 * Toggle an MCP server enabled/disabled.
 * - Project (.mcp.json) servers: toggled via disabledMcpjsonServers in ~/.claude.json
 * - User-scoped servers: toggled via disabledMcpServers in ~/.claude.json (native CLI format)
 */
export function toggleMcpServer(opts: {
  name: string;
  projectPath: string;
  provider?: AgentProvider;
  disabled: boolean;
  claudeConfigDir?: string;
}): ResultAsync<void, DomainError> {
  invalidateMcpListCache(opts.projectPath);
  if (opts.provider === 'codex') {
    return ResultAsync.fromPromise(
      Promise.reject(new Error('Codex MCP enable/disable is not supported yet')),
      (error) => internal(String(error instanceof Error ? error.message : String(error))),
    );
  }

  return ResultAsync.fromPromise(
    (async () => {
      const config = await readClaudeConfig(opts);
      const settings = ensureProjectSettings(config, opts.projectPath);
      const mcpJson = await readMcpJson(opts.projectPath);

      if (isExternallyManagedMcpServer(opts.name)) {
        throw new Error(
          `Server "${opts.name}" is managed by Claude Code and cannot be toggled here`,
        );
      }

      const userServers = mergeUserMcpServers(config, settings);
      const isProjectServer = opts.name in mcpJson;
      const isUserServer = opts.name in userServers;

      if (!isProjectServer && !isUserServer) {
        throw new Error(`Server "${opts.name}" not found in any config`);
      }

      if (isProjectServer) {
        // Toggle via disabledMcpjsonServers (for .mcp.json servers)
        if (!settings.disabledMcpjsonServers) settings.disabledMcpjsonServers = [];
        if (!settings.enabledMcpjsonServers) settings.enabledMcpjsonServers = [];

        if (opts.disabled) {
          if (!settings.disabledMcpjsonServers.includes(opts.name)) {
            settings.disabledMcpjsonServers.push(opts.name);
          }
          settings.enabledMcpjsonServers = settings.enabledMcpjsonServers.filter(
            (n) => n !== opts.name,
          );
        } else {
          settings.disabledMcpjsonServers = settings.disabledMcpjsonServers.filter(
            (n) => n !== opts.name,
          );
          if (!settings.enabledMcpjsonServers.includes(opts.name)) {
            settings.enabledMcpjsonServers.push(opts.name);
          }
        }
      } else {
        // Toggle via disabledMcpServers (native CLI format for user-scoped servers)
        if (!settings.disabledMcpServers) settings.disabledMcpServers = [];

        if (opts.disabled) {
          if (!settings.disabledMcpServers.includes(opts.name)) {
            settings.disabledMcpServers.push(opts.name);
          }
        } else {
          settings.disabledMcpServers = settings.disabledMcpServers.filter((n) => n !== opts.name);
          // Also clear root-level disables so re-enable works when the server was
          // disabled globally (config.disabledMcpServers) rather than per-project.
          if (config.disabledMcpServers?.includes(opts.name)) {
            config.disabledMcpServers = config.disabledMcpServers.filter((n) => n !== opts.name);
          }
        }
      }

      await writeClaudeConfig(config, opts);
      log.info('Toggled MCP server', {
        namespace: 'mcp-service',
        name: opts.name,
        disabled: opts.disabled,
      });
    })(),
    (error) => internal(String(error instanceof Error ? error.message : String(error))),
  );
}

/**
 * Parse the text output of `claude mcp list`.
 *
 * Handles formats from `claude mcp list`:
 *   name: url (HTTP|SSE) - status       → HTTP/SSE server with explicit type
 *   name: command args - status          → stdio server (no type in parens)
 *   claude.ai Label: https://url - status → Claude.ai connector (name may contain spaces)
 *   plugin:org:tool: command - status   → Plugin-provided MCP server
 */
export function parseMcpListOutput(output: string): McpServer[] {
  const servers: McpServer[] = [];
  const lines = output.split('\n').filter((l) => l.trim());

  for (const line of lines) {
    const trimmed = line.trim();
    if (
      !trimmed ||
      trimmed.startsWith('─') ||
      trimmed.startsWith('Name') ||
      trimmed.startsWith('Checking')
    )
      continue;

    // Claude.ai connectors — display name includes spaces before the URL colon
    const claudeAiMatch = trimmed.match(/^(claude\.ai [^:]+):\s+(https?:\/\/\S+)\s+-\s+(.+)/);
    if (claudeAiMatch) {
      const server: McpServer = {
        name: claudeAiMatch[1].trim(),
        type: 'http',
        url: claudeAiMatch[2].trim(),
        toggleable: false,
      };
      applyStatus(server, claudeAiMatch[3].trim().toLowerCase());
      servers.push(server);
      continue;
    }

    // Plugin MCP servers — name is a single token with colons
    const pluginMatch = trimmed.match(/^(plugin:\S+):\s+(.+?)\s+-\s+(.+)/);
    if (pluginMatch) {
      const value = pluginMatch[2].trim();
      const server: McpServer = { name: pluginMatch[1], type: 'stdio', toggleable: false };
      const cmdParts = value.split(/\s+/);
      server.command = cmdParts[0];
      server.args = cmdParts.slice(1);
      applyStatus(server, pluginMatch[3].trim().toLowerCase());
      servers.push(server);
      continue;
    }

    // Match lines WITH explicit type: "name: value (HTTP|SSE|stdio) - status"
    const typedMatch = trimmed.match(
      /^(\S+):\s+(.+?)\s+\((HTTP|http|SSE|sse|stdio|STDIO)\)(?:\s*-\s*(.+))?/,
    );
    if (typedMatch) {
      const name = typedMatch[1];
      const value = typedMatch[2].trim();
      // SAFETY: the third capture group only matches HTTP, http, SSE, sse, stdio or
      // STDIO, so its lowercase form is one of `http`, `sse`, `stdio`.
      const type = typedMatch[3].toLowerCase() as McpServerType;
      const statusText = typedMatch[4]?.trim().toLowerCase() || '';

      const server: McpServer = { name, type };

      if (type === 'http' || type === 'sse') {
        server.url = value;
      } else if (type === 'stdio') {
        const cmdParts = value.split(/\s+/);
        server.command = cmdParts[0];
        server.args = cmdParts.slice(1);
      }

      applyStatus(server, statusText);
      servers.push(server);
      continue;
    }

    // Match lines WITHOUT explicit type: "name: command args - status"
    // These are stdio servers (the CLI omits the type for stdio)
    const untypedMatch = trimmed.match(/^(\S+):\s+(.+?)(?:\s+-\s+(.+))?$/);
    if (untypedMatch) {
      const name = untypedMatch[1];
      const value = untypedMatch[2].trim();
      const statusText = untypedMatch[3]?.trim().toLowerCase() || '';

      const server: McpServer = { name, type: 'stdio' };
      const cmdParts = value.split(/\s+/);
      server.command = cmdParts[0];
      server.args = cmdParts.slice(1);

      applyStatus(server, statusText);
      servers.push(server);
      continue;
    }

    // Fallback: tab/multi-space separated columns
    const parts = trimmed.split(/\s{2,}/);
    if (parts.length >= 2) {
      const name = parts[0].trim();
      // SAFETY: unchecked. The second column of `claude mcp list` is the transport
      // (`stdio`, `http` or `sse`) in this layout; any other text is passed through
      // as the type and gets neither a url nor a command below.
      const type = (parts[1]?.trim() || 'stdio') as McpServerType;

      const server: McpServer = { name, type };

      if (type === 'http' || type === 'sse') {
        server.url = parts[2]?.trim();
      } else if (type === 'stdio') {
        const cmdStr = parts[2]?.trim();
        if (cmdStr) {
          const cmdParts = cmdStr.split(/\s+/);
          server.command = cmdParts[0];
          server.args = cmdParts.slice(1);
        }
      }

      servers.push(server);
    }
  }

  return servers;
}

function applyStatus(server: McpServer, statusText: string): void {
  if (!statusText) return;
  if (statusText.includes('disabled')) {
    server.disabled = true;
  } else if (statusText.includes('needs auth') || statusText.includes('authentication')) {
    server.status = 'needs_auth';
  } else if (statusText.includes('error') || statusText.includes('failed')) {
    server.status = 'error';
  } else {
    server.status = 'ok';
  }
}

/**
 * Add an MCP server using the Claude CLI.
 */
export function addMcpServer(opts: {
  name: string;
  provider?: AgentProvider;
  type: McpServerType;
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  scope?: 'project' | 'user';
  projectPath: string;
  claudeConfigDir?: string;
}): ResultAsync<void, DomainError> {
  invalidateMcpListCache(opts.projectPath);
  if (opts.provider === 'codex') return addCodexMcpServer(opts);

  const binary = claudeBinaryPath();
  const cliArgs: string[] = ['mcp', 'add'];

  cliArgs.push('--transport', opts.type);

  if (opts.scope) {
    cliArgs.push('--scope', opts.scope);
  }

  // Positional args (name, url/command) MUST come before variadic flags
  // like --header and --env. Commander.js treats variadic options as greedy,
  // so placing them before the name causes the name to be consumed as a flag value.
  cliArgs.push(opts.name);

  if (opts.type === 'http' || opts.type === 'sse') {
    if (opts.url) {
      cliArgs.push(opts.url);
    }
  } else if (opts.type === 'stdio') {
    cliArgs.push('--');
    if (opts.command) {
      cliArgs.push(opts.command);
    }
    if (opts.args) {
      cliArgs.push(...opts.args);
    }
  }

  log.info('Adding MCP server', { namespace: 'mcp-service', binary, args: [...cliArgs] });

  // Variadic flags after positional args to avoid greedy consumption. Not
  // logged: they carry credentials.
  if (opts.env) {
    for (const [key, value] of Object.entries(opts.env)) {
      cliArgs.push('--env', `${key}=${value}`);
    }
  }

  if (opts.headers) {
    for (const [key, value] of Object.entries(opts.headers)) {
      cliArgs.push('--header', `${key}: ${value}`);
    }
  }

  return ResultAsync.fromPromise(
    execute(binary, cliArgs, {
      cwd: opts.projectPath,
      env: claudeProfileEnv(opts.claudeConfigDir),
      timeout: 30_000,
    }).then(() => undefined),
    (error) => {
      if (error instanceof ProcessExecutionError) {
        return processError(error.message, error.exitCode, error.stderr);
      }
      return internal(String(error));
    },
  );
}

function addCodexMcpServer(opts: {
  name: string;
  type: McpServerType;
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  projectPath: string;
}): ResultAsync<void, DomainError> {
  if (opts.headers && Object.keys(opts.headers).length > 0) {
    return ResultAsync.fromPromise(
      Promise.reject(new Error('Codex MCP CLI does not support arbitrary HTTP headers')),
      (error) => internal(String(error instanceof Error ? error.message : String(error))),
    );
  }

  const binary = getCodexBinaryPath();
  const cliArgs: string[] = ['mcp', 'add'];

  if (opts.type === 'sse') {
    return ResultAsync.fromPromise(
      Promise.reject(new Error('Codex MCP CLI supports stdio and streamable HTTP servers only')),
      (error) => internal(String(error instanceof Error ? error.message : String(error))),
    );
  }

  if (opts.type === 'stdio' && opts.env) {
    for (const [key, value] of Object.entries(opts.env)) {
      cliArgs.push('--env', `${key}=${value}`);
    }
  }

  if (opts.type === 'http') {
    if (!opts.url) {
      return ResultAsync.fromPromise(
        Promise.reject(new Error('URL is required for Codex HTTP MCP servers')),
        (error) => internal(String(error instanceof Error ? error.message : String(error))),
      );
    }
    cliArgs.push('--url', opts.url, opts.name);
  } else {
    if (!opts.command) {
      return ResultAsync.fromPromise(
        Promise.reject(new Error('Command is required for Codex stdio MCP servers')),
        (error) => internal(String(error instanceof Error ? error.message : String(error))),
      );
    }
    cliArgs.push(opts.name, '--', opts.command, ...(opts.args ?? []));
  }

  log.info('Adding Codex MCP server', { namespace: 'mcp-service', binary, args: cliArgs });

  return ResultAsync.fromPromise(
    execute(binary, cliArgs, { cwd: opts.projectPath, timeout: 30_000 }).then(() => undefined),
    (error) => {
      if (error instanceof ProcessExecutionError) {
        return processError(error.message, error.exitCode, error.stderr);
      }
      return internal(String(error));
    },
  );
}

/**
 * Remove an MCP server using the Claude CLI.
 */
export function removeMcpServer(opts: {
  name: string;
  projectPath: string;
  provider?: AgentProvider;
  scope?: 'project' | 'user';
  claudeConfigDir?: string;
}): ResultAsync<void, DomainError> {
  invalidateMcpListCache(opts.projectPath);
  if (opts.provider === 'codex') return removeCodexMcpServer(opts);

  const binary = claudeBinaryPath();
  const cliArgs: string[] = ['mcp', 'remove'];

  if (opts.scope) {
    cliArgs.push('--scope', opts.scope);
  }

  cliArgs.push(opts.name);

  log.info('Removing MCP server', { namespace: 'mcp-service', binary, args: cliArgs });

  return ResultAsync.fromPromise(
    execute(binary, cliArgs, {
      cwd: opts.projectPath,
      env: claudeProfileEnv(opts.claudeConfigDir),
      timeout: 15_000,
    }).then(() => undefined),
    (error) => {
      if (error instanceof ProcessExecutionError) {
        return processError(error.message, error.exitCode, error.stderr);
      }
      return internal(String(error));
    },
  );
}

function removeCodexMcpServer(opts: {
  name: string;
  projectPath: string;
}): ResultAsync<void, DomainError> {
  const binary = getCodexBinaryPath();
  const cliArgs: string[] = ['mcp', 'remove', opts.name];

  log.info('Removing Codex MCP server', { namespace: 'mcp-service', binary, args: cliArgs });

  return ResultAsync.fromPromise(
    execute(binary, cliArgs, { cwd: opts.projectPath, timeout: 15_000 }).then(() => undefined),
    (error) => {
      if (error instanceof ProcessExecutionError) {
        return processError(error.message, error.exitCode, error.stderr);
      }
      return internal(String(error));
    },
  );
}

export { RECOMMENDED_SERVERS } from './mcp-recommended-servers.js';
