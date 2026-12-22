/**
 * AgentExecutor — runs an agentic loop via direct HTTP calls to the LLM endpoint.
 *
 * Loop:
 *   1. Send system prompt + prompt to the LLM endpoint /chat/completions
 *   2. If the response contains tool_calls → execute tools locally → append tool messages
 *   3. Repeat until no tool_calls or maxTurns reached
 *   4. Parse final text as structured AgentResult JSON
 *
 * Uses the OpenAI-compatible Chat Completions protocol.
 */

import { lookup } from 'dns/promises';
import { readFileSync, existsSync, writeFileSync } from 'fs';
import { isIP } from 'net';
import { join } from 'path';

import type { JsonObject } from '@funny/shared/json';
import { parseStoredJson } from '@funny/shared/json-validation';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';

import { createDebugLogger } from '../../debug.js';
import { executeShell } from '../../git/process.js';
import { isJsonPayloadObject } from '../json-payload.js';
import type { AgentRole, AgentContext, AgentResult, Finding } from './agent-context.js';
import { createBrowserTools, type BrowserToolsHandle } from './browser-tools.js';
import { loadContextDocs } from './context-loader.js';

const log = createDebugLogger('llm');

/**
 * Security HI-5 — minimal SSRF guard for the LLM provider URL.
 *
 * The full `safeFetch` / `ssrf-guard.ts` lives in `packages/runtime` and we
 * can't depend on it here (core must not import from runtime). The actual
 * exploit class we care about is cloud-metadata exfiltration via
 * attacker-controlled `baseURL`: a model config that points at
 * `http://169.254.169.254/...` would let the runner's IAM credentials leak
 * to whoever set the config. Local providers (Ollama, CLIProxyAPI) legitimately
 * use loopback, so we don't refuse RFC1918/loopback here — only the always-
 * blocked ranges (link-local incl. IMDS, IPv4 "this-network", IPv6
 * link-local + v4-mapped wrappers around the same).
 *
 * If a stricter policy is desired the runtime-side `safeFetchUserUrl`
 * already exists; this inline check is just the floor.
 */
function isImdsOrAliasV4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p))) return false;
  // 169.254.0.0/16 — link-local incl. AWS/GCP/Azure IMDS at 169.254.169.254
  if (parts[0] === 169 && parts[1] === 254) return true;
  // 0.0.0.0/8 — "this network"; some IMDS endpoints accept it as an alias
  if (parts[0] === 0) return true;
  return false;
}

function isImdsOrAliasV6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower.startsWith('fe80:')) return true; // link-local
  const v4MappedMatch = lower.match(/^::ffff:([\d.]+)$/);
  if (v4MappedMatch && isIP(v4MappedMatch[1]) === 4) return isImdsOrAliasV4(v4MappedMatch[1]);
  return false;
}

export async function assertNotImds(rawUrl: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`AgentExecutor: invalid baseURL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`AgentExecutor: refusing non-http(s) baseURL (${parsed.protocol})`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('AgentExecutor: refusing baseURL with embedded credentials');
  }
  const rawHost = parsed.hostname;
  if (!rawHost) throw new Error('AgentExecutor: baseURL has no hostname');
  const hostname =
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  const literalFamily = isIP(hostname);
  if (literalFamily === 4) {
    if (isImdsOrAliasV4(hostname)) {
      throw new Error(
        `AgentExecutor: baseURL points at cloud-metadata / this-network (${hostname})`,
      );
    }
    return;
  }
  if (literalFamily === 6) {
    if (isImdsOrAliasV6(hostname)) {
      throw new Error(`AgentExecutor: baseURL points at link-local IPv6 (${hostname})`);
    }
    return;
  }
  const records = await lookup(hostname, { all: true });
  for (const r of records) {
    const family: 4 | 6 = r.family === 6 ? 6 : 4;
    const bad = family === 4 ? isImdsOrAliasV4(r.address) : isImdsOrAliasV6(r.address);
    if (bad) {
      throw new Error(
        `AgentExecutor: baseURL host ${hostname} resolves to cloud-metadata/link-local (${r.address})`,
      );
    }
  }
}

// ── Types ────────────────────────────────────────────────────

/** Tool call from run result */
export interface ToolCallInfo {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ToolCallInfo[];
  tool_call_id?: string;
}

interface ChatResponse {
  choices?: Array<{ message: ChatMessage }>;
  usage?: { prompt_tokens: number; completion_tokens: number };
  error?: { message: string };
}

/** Tool result after local execution */
export interface ToolResult {
  toolCallId: string;
  toolName: string;
  result: string;
}

/** Step data passed to onStepFinish callback */
export interface StepInfo {
  stepNumber: number;
  text: string;
  toolCalls: ToolCallInfo[];
  toolResults: ToolResult[];
  finishReason: string;
  usage?: { input_tokens: number; output_tokens: number };
}

// ToolDef interface lives in ./types.js to avoid an import cycle with
// browser-tools (which needs the type but is consumed by this file).
export type { ToolDef } from './types.js';
import { defineTool, type ToolDef } from './types.js';

type ChatCompletionTool = ReturnType<typeof toChatCompletionTools>[number];

/** Load project-specific docs for progressive disclosure. */
async function loadProjectKnowledge(role: AgentRole, cwd: string): Promise<string> {
  if (!role.contextDocs?.length) return '';
  return loadContextDocs({ cwd, patterns: role.contextDocs });
}

function toStepUsage(usage: ChatResponse['usage']): StepInfo['usage'] {
  if (!usage) return undefined;
  return { input_tokens: usage.prompt_tokens ?? 0, output_tokens: usage.completion_tokens ?? 0 };
}

/** Convert local tool definitions into Chat Completions `tools` entries. */
function toChatCompletionTools(tools: Record<string, ToolDef>) {
  // SAFETY: `def.parameters` is a zod v4 schema while zod-to-json-schema 3.x is
  // typed against zod v3's ZodType. It does not throw on a v4 schema: it
  // returns a schema with no properties, so the model gets an open parameter
  // schema for tools without a `jsonSchema`.
  return Object.entries(tools).map(([name, def]) => ({
    type: 'function' as const,
    function: {
      name,
      description: def.description,
      parameters: def.jsonSchema ?? zodToJsonSchema(def.parameters as any),
    },
  }));
}

/** Run each requested tool locally and append its `tool` message. */
async function executeToolCalls(
  toolCalls: ToolCallInfo[],
  run: {
    tools: Record<string, ToolDef>;
    messages: ChatMessage[];
    options: Pick<AgentExecutorOptions, 'beforeTool'>;
  },
): Promise<ToolResult[]> {
  const { tools, messages, options } = run;
  const toolResults: ToolResult[] = [];
  for (const tc of toolCalls) {
    const toolName = tc.function.name;
    const result = await runToolCall(tools[toolName], tc, options.beforeTool);
    toolResults.push({ toolCallId: tc.id, toolName, result });
    messages.push({ role: 'tool', tool_call_id: tc.id, content: result });
  }
  return toolResults;
}

async function runToolCall(
  toolDef: ToolDef | undefined,
  call: ToolCallInfo,
  beforeTool: AgentExecutorOptions['beforeTool'],
): Promise<string> {
  const { name: toolName, arguments: rawArgs } = call.function;
  if (!toolDef) return `Error: Unknown tool "${toolName}"`;
  const args = parseStoredJson(toolDef.parameters, rawArgs, `${toolName} arguments`);
  if (!args.ok) return `Error executing ${toolName}: ${args.error}`;
  try {
    const refusal = await beforeTool?.(call, isJsonPayloadObject(args.value) ? args.value : {});
    if (refusal) return `Error executing ${toolName}: ${refusal}`;
    return await toolDef.execute(args.value);
  } catch (err: any) {
    return `Error executing ${toolName}: ${err.message}`;
  }
}

// ── Options ───────────────────────────────────────────────────

export interface AgentExecutorOptions {
  /** Abort signal for cancellation */
  signal?: AbortSignal;
  /** Callback fired after each step (LLM call + tool execution). May return a Promise. */
  onStepFinish?: (step: StepInfo) => Promise<void> | void;
  /** Decides a call before it runs: the reason it may not, or null to run it. */
  beforeTool?: (call: ToolCallInfo, args: JsonObject) => Promise<string | null>;
  /** Tools beyond the built-in ones (funny's MCP servers), by name. */
  extraTools?: Record<string, ToolDef>;
  /** Appended to the system prompt (the extra tools' instructions). */
  extraInstructions?: string;
}

// ── Executor ──────────────────────────────────────────────────

export class AgentExecutor {
  constructor(
    private baseURL: string,
    private modelId: string,
    private apiKey?: string,
  ) {}

  async execute(
    role: AgentRole,
    context: AgentContext,
    options: AgentExecutorOptions = {},
  ): Promise<AgentResult> {
    const startTime = Date.now();

    const built = createTools(context.worktreePath, role, context);
    const tools = { ...built.tools, ...options.extraTools };
    const browserHandle = built.browserHandle;

    const projectKnowledge = await loadProjectKnowledge(role, context.worktreePath);
    const runTools = toChatCompletionTools(tools);

    const systemPrompt = [
      this.buildSystemPrompt(role, context, projectKnowledge),
      options.extraInstructions,
    ]
      .filter(Boolean)
      .join('\n\n');

    const messages: ChatMessage[] = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: this.buildUserPrompt(context) },
    ];

    let steps = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let lastText = '';

    try {
      while (steps < role.maxTurns) {
        if (options.signal?.aborted) {
          return this.makeErrorResult(role, startTime, 'Aborted');
        }

        const data = await this.requestCompletion(messages, runTools, options.signal);

        const usage = toStepUsage(data.usage);
        totalInputTokens += usage?.input_tokens ?? 0;
        totalOutputTokens += usage?.output_tokens ?? 0;

        const message = data.choices?.[0]?.message;
        if (!message) throw new Error('LLM returned no completion');
        const assistantText = message.content ?? '';
        lastText = assistantText;
        const runToolCalls = message.tool_calls;

        // If no tool calls → done
        if (!runToolCalls?.length) {
          steps++;
          await options.onStepFinish?.({
            stepNumber: steps,
            text: assistantText,
            toolCalls: [],
            toolResults: [],
            finishReason: 'stop',
            usage,
          });
          break;
        }

        messages.push({ role: 'assistant', content: message.content, tool_calls: runToolCalls });
        const toolResults = await executeToolCalls(runToolCalls, { tools, messages, options });

        steps++;

        // Fire onStepFinish with BOTH toolCalls AND toolResults
        await options.onStepFinish?.({
          stepNumber: steps,
          text: assistantText,
          toolCalls: runToolCalls,
          toolResults,
          finishReason: 'tool-calls',
          usage,
        });
      }

      // Parse the final text output as AgentResult
      return this.parseResult(role, lastText, startTime, steps, {
        promptTokens: totalInputTokens,
        completionTokens: totalOutputTokens,
      });
    } catch (err: any) {
      if (options.signal?.aborted) {
        return this.makeErrorResult(role, startTime, 'Aborted');
      }
      return this.makeErrorResult(role, startTime, err.message);
    } finally {
      if (browserHandle) {
        await browserHandle.dispose();
      }
    }
  }

  /** POST one turn to the external Chat Completions endpoint. */
  private async requestCompletion(
    messages: ChatMessage[],
    runTools: ChatCompletionTool[],
    signal: AbortSignal | undefined,
  ): Promise<ChatResponse> {
    const url = `${this.baseURL.replace(/\/$/, '')}/chat/completions`;
    // Security HI-5: block cloud-metadata / link-local destinations
    // before connecting; baseURL is user-config'd via model overrides.
    await assertNotImds(url);
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (this.apiKey) headers.set('Authorization', `Bearer ${this.apiKey}`);
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: this.modelId,
        messages,
        tools: runTools.length > 0 ? runTools : undefined,
        stream: false,
      }),
      signal,
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => 'Unknown error');
      log.error('LLM endpoint error', {
        status: response.status,
        url,
        body: errBody.slice(0, 500),
      });
      throw new Error(`the LLM endpoint returned ${response.status}: ${errBody}`);
    }

    // SAFETY: the body of a 2xx Chat Completions response, not validated.
    // Every ChatResponse field is optional and read with `?.` below, so a body
    // of another shape yields no choices instead of a crash here.
    const data = (await response.json()) as ChatResponse;
    if (data.error) {
      throw new Error(data.error?.message ?? 'Completion failed');
    }
    return data;
  }

  // ── Prompt construction ─────────────────────────────────────

  private buildSystemPrompt(role: AgentRole, context: AgentContext, projectKnowledge = ''): string {
    const previousContext =
      context.previousResults.length > 0
        ? `\n\n## Previous Agent Results\n${context.previousResults
            .map(
              (r) =>
                `- **${r.agent}**: ${r.status} (${r.findings.length} findings, ${r.fixes_applied} fixes)`,
            )
            .join('\n')}`
        : '';

    return `${role.systemPrompt}
${projectKnowledge}
## Working Context
- Branch: ${context.branch}
- Base branch: ${context.baseBranch}
- Working directory: ${context.worktreePath}
- Tier: ${context.tier}
- Files changed: ${context.diffStats.files_changed}
- Lines: +${context.diffStats.lines_added} -${context.diffStats.lines_deleted}
${previousContext}

## Output Format
When you are finished, output your findings as a JSON object with this structure:
\`\`\`json
{
  "status": "passed" | "failed",
  "findings": [
    {
      "severity": "critical" | "high" | "medium" | "low" | "info",
      "description": "...",
      "file": "path/to/file.ts",
      "line": 42,
      "fix_applied": true,
      "fix_description": "..."
    }
  ],
  "fixes_applied": 0
}
\`\`\``;
  }

  private buildUserPrompt(context: AgentContext): string {
    const files = context.diffStats.changed_files.slice(0, 50).join('\n- ');
    return `Review the changes on branch \`${context.branch}\` (compared to \`${context.baseBranch}\`).

Changed files:
- ${files}

Run your analysis and report findings. If you can fix issues, apply fixes and report them.`;
  }

  // ── Result parsing ──────────────────────────────────────────

  private parseResult(
    role: AgentRole,
    text: string,
    startTime: number,
    stepsUsed: number,
    usage: { promptTokens: number; completionTokens: number },
  ): AgentResult {
    const metadata = {
      duration_ms: Date.now() - startTime,
      turns_used: stepsUsed,
      tokens_used: { input: usage.promptTokens, output: usage.completionTokens },
      model: role.model,
      provider: role.provider,
    };

    // Try to extract JSON from the text (fenced or raw)
    const jsonMatch =
      text.match(/```json\s*([\s\S]*?)\s*```/) ?? text.match(/(\{[\s\S]*"status"[\s\S]*\})/);

    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[1] ?? jsonMatch[0]);
        return {
          agent: role.name,
          status: parsed.status ?? 'passed',
          findings: (parsed.findings ?? []).map(normalizeFinding),
          fixes_applied: parsed.fixes_applied ?? 0,
          metadata,
        };
      } catch {
        // Fall through to unstructured result
      }
    }

    // Unstructured result — wrap as info finding
    return {
      agent: role.name,
      status: 'passed',
      findings: text.trim()
        ? [{ severity: 'info', description: text.trim(), fix_applied: false }]
        : [],
      fixes_applied: 0,
      metadata,
    };
  }

  private makeErrorResult(role: AgentRole, startTime: number, message: string): AgentResult {
    return {
      agent: role.name,
      status: 'error',
      findings: [{ severity: 'critical', description: message, fix_applied: false }],
      fixes_applied: 0,
      metadata: {
        duration_ms: Date.now() - startTime,
        turns_used: 0,
        tokens_used: { input: 0, output: 0 },
        model: role.model,
        provider: role.provider,
      },
    };
  }
}

// ── Tool Definitions ─────────────────────────────────────────

interface ToolsResult {
  tools: Record<string, ToolDef>;
  browserHandle: BrowserToolsHandle | null;
}

function createTools(cwd: string, role: AgentRole, context: AgentContext): ToolsResult {
  let browserHandle: BrowserToolsHandle | null = null;

  const baseTools = {
    bash: defineTool({
      description:
        'Run a shell command in the working directory. Returns stdout, stderr, and exit code.',
      parameters: z.object({
        command: z.string().describe('The shell command to execute'),
        timeout: z.number().optional().describe('Timeout in milliseconds (default: 30000)'),
      }),
      execute: async ({ command, timeout }) => {
        const result = await executeShell(command, {
          cwd,
          timeout: timeout ?? 30_000,
          reject: false,
        });
        const parts: string[] = [];
        if (result.stdout) parts.push(result.stdout);
        if (result.stderr) parts.push(`stderr:\n${result.stderr}`);
        parts.push(`exit_code: ${result.exitCode}`);
        return parts.join('\n');
      },
    }),

    read: defineTool({
      description: 'Read a file. Returns numbered lines.',
      parameters: z.object({
        path: z.string().describe('Relative file path to read'),
        offset: z.number().optional().describe('Line number to start reading from (1-indexed)'),
        limit: z.number().optional().describe('Maximum number of lines to read'),
      }),
      execute: async ({ path: relPath, offset, limit }) => {
        const filePath = join(cwd, relPath);
        if (!existsSync(filePath)) {
          return `Error: File not found: ${relPath}`;
        }
        const content = readFileSync(filePath, 'utf-8');
        const lines = content.split('\n');
        const start = (offset ?? 1) - 1;
        const count = limit ?? lines.length;
        const slice = lines.slice(start, start + count);
        return slice.map((line, i) => `${String(start + i + 1).padStart(6)}\t${line}`).join('\n');
      },
    }),

    edit: defineTool({
      description: 'Edit a file by replacing an exact string match.',
      parameters: z.object({
        path: z.string().describe('Relative file path to edit'),
        old_text: z.string().describe('Exact text to find (must match exactly)'),
        new_text: z.string().describe('Replacement text'),
      }),
      execute: async ({ path: relPath, old_text, new_text }) => {
        const filePath = join(cwd, relPath);
        if (!existsSync(filePath)) {
          return `Error: File not found: ${relPath}`;
        }
        const content = readFileSync(filePath, 'utf-8');
        if (!content.includes(old_text)) {
          return `Error: old_text not found in ${relPath}. Ensure the text matches exactly.`;
        }
        writeFileSync(filePath, content.replace(old_text, new_text), 'utf-8');
        return `Successfully edited ${relPath}`;
      },
    }),

    glob: defineTool({
      description: 'Find files matching a glob pattern.',
      parameters: z.object({
        pattern: z.string().describe('Glob pattern (e.g., "**/*.ts")'),
      }),
      execute: async ({ pattern }) => {
        const glob = new Bun.Glob(pattern);
        const matches: string[] = [];
        for await (const match of glob.scan({ cwd, dot: false })) {
          matches.push(match);
          if (matches.length >= 500) break;
        }
        return matches.join('\n') || 'No files matched.';
      },
    }),

    grep: defineTool({
      description:
        'Search file contents for a pattern. Returns matching lines with paths and line numbers.',
      parameters: z.object({
        pattern: z.string().describe('Text or regex pattern to search for'),
        path: z
          .string()
          .optional()
          .describe('Directory or file to search in (relative, default: ".")'),
        file_glob: z.string().optional().describe('File glob filter (e.g., "*.ts")'),
      }),
      execute: async ({ pattern, path: searchPath, file_glob }) => {
        // Build a grep command that works across platforms.
        // Try rg first, fall back to grep -r if rg is not installed.
        const target = searchPath ?? '.';
        const globFlag = file_glob ? ` --glob '${file_glob}'` : '';
        const cmd = `rg '${pattern.replace(/'/g, "'\\''")}' '${target}' --line-number --no-heading --color=never${globFlag} 2>/dev/null || grep -r -n '${pattern.replace(/'/g, "'\\''")}' '${target}'${file_glob ? ` --include='${file_glob}'` : ''}`;
        const result = await executeShell(cmd, { cwd, timeout: 15_000, reject: false });
        return result.stdout || 'No matches.';
      },
    }),
  } satisfies Record<string, ToolDef>;

  // Merge browser tools if role requests them
  if (role.tools.includes('browser')) {
    // SAFETY: `metadata.appUrl` is set by the pipeline caller as the URL of the
    // app under test; metadata is an untyped bag, so it is not checked here.
    const appUrl = context.metadata?.appUrl as string | undefined;
    if (appUrl) {
      browserHandle = createBrowserTools({ appUrl });
      Object.assign(baseTools, browserHandle.tools);
    }
  }

  return { tools: baseTools, browserHandle };
}

// ── Helpers ───────────────────────────────────────────────────

function normalizeFinding(raw: any): Finding {
  return {
    severity: raw.severity ?? 'info',
    description: raw.description ?? '',
    file: raw.file,
    line: raw.line,
    fix_applied: raw.fix_applied ?? false,
    fix_description: raw.fix_description,
  };
}
