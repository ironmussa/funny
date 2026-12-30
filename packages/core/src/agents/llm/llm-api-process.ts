/**
 * LLMApiProcess — bridge between the direct HTTP agent system and
 * the existing IAgentProcess interface.
 *
 * Extends BaseAgentProcess so it plugs directly into:
 *   - AgentOrchestrator (start/stop/events)
 *   - PipelineRunner (CLIMessage events)
 *   - AgentRunner on the server (DB persistence, WebSocket)
 *
 * The prompt can be:
 *   1. JSON `{role, context}` — structured pipeline mode
 *   2. Plain text — interactive mode with a default role
 */

import { randomUUID } from 'crypto';

import type { JsonObject } from '@funny/shared/json';
import { z } from 'zod';

import { BaseAgentProcess, type ResultSubtype } from '../base-process.js';
import { isJsonPayloadObject } from '../json-payload.js';
import { connectMcpTools, mcpInstructionsBlock, type McpToolBridge } from '../mcp-tool-bridge.js';
import { askedCallOf, holdToMode, ToolApprovals } from '../tool-approval.js';
import type { CLIMessage, PermissionDecision } from '../types.js';
import type { AgentRole, AgentContext, AgentResult } from './agent-context.js';
import { AgentExecutor, type StepInfo, type ToolCallInfo } from './agent-executor.js';
import { ModelFactory } from './model-factory.js';
import { defineTool, type ToolDef } from './types.js';

/** funny's MCP tools (and any other HTTP MCP server) as executor tools. */
function bridgedToolDefs(bridge: McpToolBridge, signal: AbortSignal): Record<string, ToolDef> {
  return Object.fromEntries(
    bridge.tools.map((tool) => [
      tool.name,
      defineTool({
        description: tool.description,
        parameters: z.record(z.string(), z.unknown()),
        jsonSchema: tool.inputSchema,
        execute: async (args) => {
          // `parameters` parsed the model's JSON arguments into an object.
          const result = await tool.call(isJsonPayloadObject(args) ? args : {}, signal);
          return result.isError ? `Error: ${result.text}` : result.text;
        },
      }),
    ]),
  );
}

/** This loop's built-in tools under the names saved rules and permissions use. */
const LOOP_TOOL_NAMES = new Map([
  ['bash', 'Bash'],
  ['read', 'Read'],
  ['edit', 'Edit'],
  ['glob', 'Glob'],
  ['grep', 'Grep'],
]);

/** Dollars per million tokens. */
const DEFAULT_PRICE = { input: 3, output: 15 };

/**
 * The first entry whose name matches is the model's price, so a version goes
 * before its family. A model comes as its short key (`sonnet-5.6`) or its full
 * id (`claude-sonnet-5-6`).
 */
const MODEL_PRICES = [
  { name: /sonnet-5[.-]6/, input: 2, output: 10 },
  { name: /haiku-5[.-]5/, input: 0.1, output: 0.5 },
  { name: /opus/, input: 15, output: 75 },
  { name: /sonnet/, input: 3, output: 15 },
  { name: /haiku/, input: 0.25, output: 1.25 },
  { name: /gpt-4/, input: 10, output: 30 },
  { name: /gpt-3\.5/, input: 0.5, output: 1.5 },
  { name: /llama|mistral/, input: 0, output: 0 },
];

/** The role and context a prompt carries (or the defaults for a plain-text prompt). */
interface PromptPayload {
  role: AgentRole;
  context: AgentContext;
}

export class LLMApiProcess extends BaseAgentProcess {
  private modelFactory: ModelFactory;
  private readonly approvals = new ToolApprovals((card) => this.emit('message', card));

  constructor(options: import('../types.js').ClaudeProcessOptions, modelFactory?: ModelFactory) {
    super(options);
    this.modelFactory = modelFactory ?? new ModelFactory();
  }

  protected async runProcess(): Promise<void> {
    const sessionId = this.options.sessionId ?? randomUUID();
    const startTime = Date.now();
    let numTurns = 0;
    let totalCost = 0;
    let bridge: McpToolBridge | null = null;

    try {
      const { role, context } = this.parsePromptPayload();

      // Resolve provider config
      const resolved = this.modelFactory.resolve(role.provider, role.model);

      // Create executor with direct HTTP
      const executor = new AgentExecutor(resolved.baseURL, resolved.modelId, resolved.apiKey);

      // funny's own tools (and other HTTP MCP servers) — this loop has no MCP client.
      bridge = await connectMcpTools(this.options.mcpServers);

      // Emit init
      const toolNames = [
        'bash',
        'read',
        'edit',
        'glob',
        'grep',
        ...bridge.tools.map((t) => t.name),
      ];
      this.emitInit(sessionId, toolNames, role.model, context.worktreePath);

      // Execute with step callbacks for CLIMessage bridging
      const agentResult = await executor.execute(role, context, {
        signal: this.abortController.signal,
        beforeTool: (call, args) => this.refusalOf(call, args),
        extraTools: bridgedToolDefs(bridge, this.abortController.signal),
        extraInstructions: mcpInstructionsBlock(bridge.instructions),
        onStepFinish: (step: StepInfo) => {
          this.emitStepAsCLIMessages(step);
        },
      });

      numTurns = agentResult.metadata.turns_used;
      totalCost = this.estimateCost(agentResult);

      const subtype: ResultSubtype =
        // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
        agentResult.status === 'error'
          ? 'error_during_execution'
          : agentResult.status === 'timeout'
            ? 'error_max_turns'
            : 'success';

      this.emitResult({
        sessionId,
        subtype,
        startTime,
        numTurns,
        totalCost,
        result: JSON.stringify(agentResult, null, 2),
      });
    } catch (err: any) {
      if (this.isAborted) return;
      this.emitResult({
        sessionId,
        subtype: 'error_during_execution',
        startTime,
        numTurns,
        totalCost,
        result: err.message,
        errors: [err.message],
      });
    } finally {
      await bridge?.close();
      this.finalize();
    }
  }

  // ── Approvals ───────────────────────────────────────────────

  /** Hold a call to the thread's permission mode, under funny's name for the tool. */
  private async refusalOf(call: ToolCallInfo, args: JsonObject): Promise<string | null> {
    const name = call.function.name;
    const asked = askedCallOf(LOOP_TOOL_NAMES.get(name) ?? name, args);
    const answer = await holdToMode(
      this.options,
      this.approvals,
      { ...asked, toolCallId: call.id },
      this.abortController.signal,
    );
    return answer.allowed ? null : answer.reason;
  }

  // fallow-ignore-next-line unused-class-member -- called through IAgentProcess by the orchestrator
  async respondToPermission(requestId: string, decision: PermissionDecision): Promise<boolean> {
    return this.approvals.respond(requestId, decision);
  }

  // fallow-ignore-next-line unused-class-member -- called through IAgentProcess by the orchestrator
  getPendingPermission(requestId: string) {
    return this.approvals.get(requestId);
  }

  // ── Prompt parsing ──────────────────────────────────────────

  private parsePromptPayload(): PromptPayload {
    try {
      const parsed = JSON.parse(this.options.prompt);
      if (parsed.role && parsed.context) {
        return { role: parsed.role, context: parsed.context };
      }
    } catch {
      // Not JSON — treat as plain text prompt
    }

    // Default: generic interactive role
    const providerName = this.detectProvider();
    return {
      role: {
        name: 'interactive',
        systemPrompt: "You are a helpful coding assistant. Answer the user's request.",
        model: this.options.model ?? 'claude-sonnet-4-5-20250929',
        provider: providerName,
        tools: [],
        maxTurns: this.options.maxTurns ?? 50,
      },
      context: {
        branch: 'unknown',
        worktreePath: this.options.cwd,
        tier: 'small',
        diffStats: { files_changed: 0, lines_added: 0, lines_deleted: 0, changed_files: [] },
        previousResults: [],
        baseBranch: 'main',
      },
    };
  }

  private detectProvider(): string {
    const model = this.options.model ?? '';
    if (model.includes('claude')) return 'anthropic';
    if (
      model.includes('gpt') ||
      model.includes('o1') ||
      model.includes('o3') ||
      model.includes('o4')
    )
      return 'openai';
    if (model.includes('llama') || model.includes('mistral') || model.includes('codellama'))
      return 'ollama';
    return 'anthropic';
  }

  // ── CLIMessage emission from agent steps ───────────────────

  private emitStepAsCLIMessages(step: StepInfo): void {
    // Emit assistant text
    if (step.text) {
      const cliMsg: CLIMessage = {
        type: 'assistant',
        message: {
          id: randomUUID(),
          content: [{ type: 'text' as const, text: step.text }],
          usage: step.usage,
        },
      };
      this.emit('message', cliMsg);
    }

    // Emit tool calls
    if (step.toolCalls?.length) {
      for (const tc of step.toolCalls) {
        const toolUseMsg: CLIMessage = {
          type: 'assistant',
          message: {
            id: randomUUID(),
            content: [
              {
                type: 'tool_use' as const,
                id: tc.id,
                name: tc.function.name,
                input: JSON.parse(tc.function.arguments),
              },
            ],
          },
        };
        this.emit('message', toolUseMsg);
      }
    }

    // Emit tool results
    if (step.toolResults?.length) {
      for (const tr of step.toolResults) {
        const toolResultMsg: CLIMessage = {
          type: 'user',
          message: {
            content: [
              {
                type: 'tool_result' as const,
                tool_use_id: tr.toolCallId,
                content: isString(tr.result) ? tr.result : JSON.stringify(tr.result),
              },
            ],
          },
        };
        this.emit('message', toolResultMsg);
      }
    }
  }

  // ── Cost estimation ─────────────────────────────────────────

  private estimateCost(result: AgentResult): number {
    const { input, output } = result.metadata.tokens_used;
    const model = result.metadata.model;

    // Haiku 5.5 costs more for a prompt over 100K tokens. That price is not applied:
    // only the run's summed tokens are known here, not the size of each prompt.
    const price = MODEL_PRICES.find(({ name }) => name.test(model)) ?? DEFAULT_PRICE;
    return (input * price.input + output * price.output) / 1_000_000;
  }
}

function isString<T>(value: T): value is T & string {
  return typeof value === 'string';
}
