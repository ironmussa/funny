/**
 * Async filesystem scanner for provider-tagged agent resources (skills and
 * custom slash commands). Runs on `node:fs/promises` with a short TTL and
 * in-flight deduplication so slow mounts (e.g. FUSE/NTFS) never block the
 * runner event loop during `GET /api/skills/resources` or `startAgent`.
 */

import { access, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import type { AgentResource, Skill } from '@funny/shared';
import { parseStoredJson } from '@funny/shared/json-validation';
import { z } from 'zod';

import { log } from '../lib/logger.js';
import { isString } from '../lib/value-guards.js';
import { defaultClaudeConfigDir, normalizeClaudeConfigDir } from '../utils/claude-profile-paths.js';

const AGENTS_DIR = join(homedir(), '.agents');
const SKILLS_DIR = join(AGENTS_DIR, 'skills');
const LOCK_FILE = join(AGENTS_DIR, '.skill-lock.json');
const CODEX_SKILLS_DIR = join(homedir(), '.codex', 'skills');

const CLAUDE_ONLY: AgentResource['compatibleProviders'] = ['claude'];
const CODEX_ONLY: AgentResource['compatibleProviders'] = ['codex'];

export interface ClaudeResourceScanOptions {
  claudeConfigDir?: string;
}

const lockFileSchema = z.object({
  version: z.number().optional(),
  skills: z
    .record(
      z.string(),
      z.object({
        source: z.string().default(''),
        sourceType: z.string().optional(),
        sourceUrl: z.string().optional(),
        installedAt: z.string().optional(),
        updatedAt: z.string().optional(),
      }),
    )
    .default({}),
});

const installedPluginsSchema = z.object({
  version: z.number().optional(),
  plugins: z
    .record(
      z.string(),
      z.array(
        z.object({
          installPath: z.string(),
          installedAt: z.string().optional(),
          lastUpdated: z.string().optional(),
        }),
      ),
    )
    .default({}),
});

interface PluginLayout {
  name: string;
  commandFiles: string[];
  skillFiles: string[];
}

interface PluginManifest {
  name: string;
  commands: string[];
  skills: string[];
}

export interface SkillFrontmatter {
  name?: string;
  description?: string;
}

export interface CommandFrontmatter {
  description?: string;
  threadMode?: 'local' | 'worktree';
}

const manifestPathsSchema = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .catch(undefined)
  .transform((v) => (v === undefined ? [] : isString(v) ? [v] : v));

const pluginManifestSchema = z.object({
  name: z.string().optional().catch(undefined),
  commands: manifestPathsSchema,
  skills: manifestPathsSchema,
});

function claudeConfigDir(options: ClaudeResourceScanOptions = {}): string {
  return normalizeClaudeConfigDir(options.claudeConfigDir) ?? defaultClaudeConfigDir();
}

function parseThreadMode(value: string | undefined): 'local' | 'worktree' | undefined {
  const normalized = value?.trim().replace(/^['"]|['"]$/g, '');
  return normalized === 'local' || normalized === 'worktree' ? normalized : undefined;
}

export function parseSkillFrontmatterContent(content: string): SkillFrontmatter {
  const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
  if (!fmMatch) return {};
  const fm = fmMatch[1];
  const nameMatch = fm.match(/^name:\s*(.+)$/m);
  const descMatch = fm.match(/^description:\s*(.+)$/m);
  return {
    name: nameMatch ? nameMatch[1].trim() : undefined,
    description: descMatch ? descMatch[1].trim() : undefined,
  };
}

export function parseCommandFrontmatterContent(content: string): CommandFrontmatter {
  const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
  if (!fmMatch) return {};
  const fm = fmMatch[1];
  const descMatch = fm.match(/^description:\s*(.+)$/m);
  const threadModeMatch = fm.match(/^(?:thread-mode|threadMode):\s*(.+)$/m);
  return {
    description: descMatch ? descMatch[1].trim() : undefined,
    threadMode: parseThreadMode(threadModeMatch?.[1]),
  };
}

async function fileExistsAsync(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function parseSkillFrontmatterAsync(skillMdPath: string): Promise<SkillFrontmatter> {
  try {
    return parseSkillFrontmatterContent(await readFile(skillMdPath, 'utf-8'));
  } catch {
    return {};
  }
}

async function parseCommandFrontmatterAsync(mdPath: string): Promise<CommandFrontmatter> {
  try {
    return parseCommandFrontmatterContent(await readFile(mdPath, 'utf-8'));
  } catch {
    return {};
  }
}

function dedupeByOriginAndName(resources: AgentResource[]): AgentResource[] {
  const seen = new Set<string>();
  const out: AgentResource[] = [];
  for (const r of resources) {
    const key = `${r.origin}:${r.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

function skillToResource(
  s: Skill,
  kind: AgentResource['kind'],
  origin: AgentResource['origin'],
  commandTier?: AgentResource['commandTier'],
): AgentResource {
  return {
    kind,
    name: s.name,
    description: s.description,
    origin,
    compatibleProviders: CLAUDE_ONLY,
    usable: true,
    commandTier,
    scope: s.scope,
    sourceUrl: s.sourceUrl,
    installedAt: s.installedAt,
    updatedAt: s.updatedAt,
    threadMode: kind === 'slash-command' ? s.threadMode : undefined,
  };
}

async function scanCodexSkillsTreeAsync(
  rootDir: string,
  origin: AgentResource['origin'],
  scope: 'global' | 'project',
): Promise<AgentResource[]> {
  if (!(await fileExistsAsync(rootDir))) return [];
  const out: AgentResource[] = [];

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 3) return;
    const skillMd = join(dir, 'SKILL.md');
    if (await fileExistsAsync(skillMd)) {
      const fm = await parseSkillFrontmatterAsync(skillMd);
      out.push({
        kind: 'skill',
        name: fm.name || basename(dir),
        description: fm.description || '',
        origin,
        compatibleProviders: CODEX_ONLY,
        usable: true,
        scope,
      });
      return;
    }
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory() || entry.isSymbolicLink()) {
        await walk(join(dir, entry.name), depth + 1);
      }
    }
  };

  await walk(rootDir, 0);
  return out;
}

async function listCodexSkillResourcesAsync(projectPath?: string): Promise<AgentResource[]> {
  const roots: Array<[string, AgentResource['origin'], 'global' | 'project']> = [
    [CODEX_SKILLS_DIR, 'codex-global', 'global'],
    [SKILLS_DIR, 'codex-global', 'global'],
  ];
  if (projectPath) {
    roots.push(
      [join(projectPath, '.codex', 'skills'), 'codex-project', 'project'],
      [join(projectPath, '.agents', 'skills'), 'codex-project', 'project'],
    );
  }
  const chunks = await Promise.all(roots.map(([dir, o, s]) => scanCodexSkillsTreeAsync(dir, o, s)));
  return dedupeByOriginAndName(chunks.flat());
}

async function listSkillsAsync(): Promise<Skill[]> {
  let raw: string;
  try {
    raw = await readFile(LOCK_FILE, 'utf-8');
  } catch {
    return [];
  }
  const parsed = parseStoredJson(lockFileSchema, raw, '.skill-lock.json');
  if (!parsed.ok) {
    log.error('Failed to read skill lock file', {
      namespace: 'skills-service',
      error: parsed.error,
    });
    return [];
  }
  return await Promise.all(
    Object.entries(parsed.value.skills).map(async ([name, entry]) => {
      const fm = await parseSkillFrontmatterAsync(join(SKILLS_DIR, name, 'SKILL.md'));
      return {
        name,
        description: fm.description || '',
        source: entry.source,
        sourceUrl: entry.sourceUrl,
        installedAt: entry.installedAt,
        updatedAt: entry.updatedAt,
        scope: 'global' as const,
      };
    }),
  );
}

async function listSkillDirAsync(
  skillsDir: string,
  source: 'direct' | 'project',
  scope: 'global' | 'project',
  skipNames?: Set<string>,
): Promise<Skill[]> {
  let entries;
  try {
    entries = await readdir(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const skills: Skill[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (skipNames?.has(entry.name)) continue;
    const skillMdPath = join(skillsDir, entry.name, 'SKILL.md');
    if (!(await fileExistsAsync(skillMdPath))) continue;
    const fm = await parseSkillFrontmatterAsync(skillMdPath);
    skills.push({
      name: fm.name || entry.name,
      description: fm.description || '',
      source,
      scope,
    });
  }
  return skills;
}

async function listCommandFilesAsync(commandsDir: string, prefix = ''): Promise<Skill[]> {
  let entries;
  try {
    entries = await readdir(commandsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const commands: Skill[] = [];
  for (const entry of entries) {
    const segment = prefix ? `${prefix}:${entry.name}` : entry.name;
    const fullPath = join(commandsDir, entry.name);
    if (entry.isDirectory() || entry.isSymbolicLink()) {
      if (await fileExistsAsync(fullPath)) {
        commands.push(...(await listCommandFilesAsync(fullPath, segment)));
      }
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const fm = await parseCommandFrontmatterAsync(fullPath);
    commands.push({
      name: segment.slice(0, -'.md'.length),
      description: fm.description || '',
      source: 'project',
      scope: 'project',
      threadMode: fm.threadMode,
    });
  }
  return commands;
}

async function mdFilesInAsync(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((f) => f.endsWith('.md')).map((f) => join(dir, f));
  } catch {
    return [];
  }
}

async function skillFilesInAsync(dir: string): Promise<string[]> {
  const own = join(dir, 'SKILL.md');
  if (await fileExistsAsync(own)) return [own];
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const candidates = entries
      .filter((e) => e.isDirectory())
      .map((e) => join(dir, e.name, 'SKILL.md'));
    const checked = await Promise.all(
      candidates.map(async (f) => ((await fileExistsAsync(f)) ? f : null)),
    );
    return checked.filter((f): f is string => f !== null);
  } catch {
    return [];
  }
}

async function readPluginLayoutAsync(
  installPath: string,
  pluginKey: string,
): Promise<PluginLayout> {
  const fallback: PluginManifest = { name: pluginKey.split('@')[0], commands: [], skills: [] };
  let manifest = fallback;
  try {
    const raw = await readFile(join(installPath, '.claude-plugin', 'plugin.json'), 'utf-8');
    const parsed = parseStoredJson(pluginManifestSchema, raw, 'plugin.json');
    if (parsed.ok) manifest = { ...parsed.value, name: parsed.value.name || fallback.name };
  } catch {
    // Missing or unreadable manifest uses fallback name and default folders.
  }

  const commandFiles = new Set(await mdFilesInAsync(join(installPath, 'commands')));
  for (const rel of manifest.commands) {
    const abs = join(installPath, rel);
    const found = abs.endsWith('.md')
      ? (await fileExistsAsync(abs))
        ? [abs]
        : []
      : await mdFilesInAsync(abs);
    for (const f of found) commandFiles.add(f);
  }

  const skillDirs = ['skills', ...manifest.skills].map((rel) => join(installPath, rel));
  const skillLists = await Promise.all(skillDirs.map(skillFilesInAsync));
  return {
    name: manifest.name,
    commandFiles: [...commandFiles],
    skillFiles: [...new Set(skillLists.flat())],
  };
}

async function scanPluginResourcesAsync(
  options: ClaudeResourceScanOptions = {},
): Promise<AgentResource[]> {
  let raw: string;
  try {
    raw = await readFile(
      join(claudeConfigDir(options), 'plugins', 'installed_plugins.json'),
      'utf-8',
    );
  } catch {
    return [];
  }
  const parsed = parseStoredJson(installedPluginsSchema, raw, 'installed_plugins.json');
  if (!parsed.ok) {
    log.error('Failed to scan plugin resources', {
      namespace: 'skills-service',
      error: parsed.error,
    });
    return [];
  }
  const resources: AgentResource[] = [];
  for (const [pluginKey, installations] of Object.entries(parsed.value.plugins)) {
    const install = installations?.[0];
    if (!install || !(await fileExistsAsync(install.installPath))) continue;
    const plugin = await readPluginLayoutAsync(install.installPath, pluginKey);
    for (const cmdPath of plugin.commandFiles) {
      const fm = await parseCommandFrontmatterAsync(cmdPath);
      resources.push({
        kind: 'slash-command',
        name: `${plugin.name}:${basename(cmdPath, '.md')}`,
        description: fm.description || '',
        origin: 'claude-plugin',
        compatibleProviders: CLAUDE_ONLY,
        usable: true,
        commandTier: 'custom',
        scope: 'global',
        installedAt: install.installedAt,
        updatedAt: install.lastUpdated,
        threadMode: fm.threadMode,
      });
    }
    for (const skillMdPath of plugin.skillFiles) {
      const fm = await parseSkillFrontmatterAsync(skillMdPath);
      resources.push({
        kind: 'skill',
        name: `${plugin.name}:${fm.name || basename(dirname(skillMdPath))}`,
        description: fm.description || '',
        origin: 'claude-plugin',
        compatibleProviders: CLAUDE_ONLY,
        usable: true,
        scope: 'global',
        installedAt: install.installedAt,
        updatedAt: install.lastUpdated,
      });
    }
  }
  return resources;
}

async function listClaudeSkillResourcesAsync(
  projectPath?: string,
  options: ClaudeResourceScanOptions = {},
): Promise<AgentResource[]> {
  const lockFileSkills = await listSkillsAsync();
  const lockFileNames = new Set(lockFileSkills.map((s) => s.name));
  const [directSkills, projectSkills, pluginResources] = await Promise.all([
    listSkillDirAsync(join(claudeConfigDir(options), 'skills'), 'direct', 'global', lockFileNames),
    projectPath
      ? listSkillDirAsync(join(projectPath, '.claude', 'skills'), 'project', 'project')
      : Promise.resolve([]),
    scanPluginResourcesAsync(options),
  ]);

  return [
    ...lockFileSkills.map((s) => skillToResource(s, 'skill', 'claude-global')),
    ...directSkills.map((s) => skillToResource(s, 'skill', 'claude-global')),
    ...projectSkills.map((s) => skillToResource(s, 'skill', 'claude-project')),
    ...pluginResources.filter((r) => r.kind === 'skill'),
  ];
}

async function listClaudeCustomCommandResourcesAsync(
  projectPath?: string,
  options: ClaudeResourceScanOptions = {},
): Promise<AgentResource[]> {
  const [projectCommands, pluginResources] = await Promise.all([
    projectPath
      ? listCommandFilesAsync(join(projectPath, '.claude', 'commands'))
      : Promise.resolve([]),
    scanPluginResourcesAsync(options),
  ]);

  return [
    ...projectCommands.map((c) => skillToResource(c, 'slash-command', 'claude-project', 'custom')),
    ...pluginResources.filter((r) => r.kind === 'slash-command'),
  ];
}

const RESOURCE_SCAN_CACHE_TTL_MS = 5_000;
const resourceScanCache = new Map<string, { value: AgentResource[]; expiresAt: number }>();
const resourceScanInFlight = new Map<string, Promise<AgentResource[]>>();

export function clearResourceScanCache(): void {
  resourceScanCache.clear();
  resourceScanInFlight.clear();
}

function cachedResourceScan(
  key: string,
  scan: () => Promise<AgentResource[]>,
): Promise<AgentResource[]> {
  const now = Date.now();
  const cached = resourceScanCache.get(key);
  if (cached && cached.expiresAt > now) return Promise.resolve(cached.value);
  const inFlight = resourceScanInFlight.get(key);
  if (inFlight) return inFlight;

  const task = scan()
    .then((value) => {
      resourceScanCache.set(key, { value, expiresAt: Date.now() + RESOURCE_SCAN_CACHE_TTL_MS });
      return value;
    })
    .finally(() => {
      if (resourceScanInFlight.get(key) === task) resourceScanInFlight.delete(key);
    });
  resourceScanInFlight.set(key, task);
  return task;
}

/**
 * Provider-general entry point used by the resolver: returns the filesystem
 * SKILLS owned by `provider`. Runs asynchronously so slow filesystems (such as
 * FUSE/NTFS project mounts) never block the runner event loop.
 */
export function listSkillResourcesForProvider(
  provider: string,
  projectPath?: string,
  options: ClaudeResourceScanOptions = {},
): Promise<AgentResource[]> {
  if (provider !== 'claude' && provider !== 'codex') return Promise.resolve([]);
  const key = `skills:${provider}:${projectPath ?? ''}:${options.claudeConfigDir ?? ''}`;
  return cachedResourceScan(key, () =>
    provider === 'claude'
      ? listClaudeSkillResourcesAsync(projectPath, options)
      : listCodexSkillResourcesAsync(projectPath),
  );
}

/**
 * Provider-general entry point: returns the filesystem CUSTOM slash commands
 * owned by `provider`. Only Claude has a filesystem custom-command location
 * (.claude/commands) in v1; every other provider's commands come from its
 * live session instead.
 */
export function listCustomCommandResourcesForProvider(
  provider: string,
  projectPath?: string,
  options: ClaudeResourceScanOptions = {},
): Promise<AgentResource[]> {
  if (provider !== 'claude') return Promise.resolve([]);
  const key = `commands:${provider}:${projectPath ?? ''}:${options.claudeConfigDir ?? ''}`;
  return cachedResourceScan(key, () => listClaudeCustomCommandResourcesAsync(projectPath, options));
}
