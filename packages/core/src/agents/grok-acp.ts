/**
 * GrokACPProcess — xAI's Grok Build CLI (`grok agent stdio`) as an ACP agent.
 *
 * The lifecycle (spawn, authentication, model, mode, permissions) is
 * {@link GenericACPProcess} with the declarative `grokManifest`. What is here is
 * what Grok sends in its own shape:
 *   - the first `tool_call` has no ACP `kind`, and its title is the raw tool
 *     name; the tool it is comes in `_meta['x.ai/tool']`.
 *   - an MCP tool runs through `use_tool`, which names it in its input.
 *   - `rawOutput` is a typed record (a command's output as a byte array), so the
 *     text of a result is read from `content` where there is one.
 *   - the context a turn left is in the response's `_meta.totalTokens`.
 *   - questions and plans are requests of its own (`grok-interaction.ts`).
 *   - left alone, it does not ask about every command (`grok-ask-plugin.ts`),
 *     and a denied call ends its turn unless the answer carries a message.
 */

import { grokManifest } from '@funny/shared/provider-manifests';
import { z } from 'zod';

import { extractACPToolOutput } from './acp-tool-input.js';
import {
  readToolCallFields,
  type ACPClientApp,
  type ACPMeta,
  type ACPRequestPermissionRequest,
  type ACPRequestPermissionResponse,
  type ACPToolCallFields,
  type ACPToolCallUpdateLike,
} from './generic-acp-helpers.js';
import { GenericACPProcess } from './generic-acp.js';
import { removeGrokAskPlugin, writeGrokAskPlugin } from './grok-ask-plugin.js';
import {
  GROK_ASK_USER_METHOD,
  GROK_EXIT_PLAN_METHOD,
  grokAnswer,
  grokAskUserSchema,
  grokExitPlanSchema,
  grokPlanDecision,
  grokQuestionInput,
} from './grok-interaction.js';
import type { ClaudeProcessOptions } from './types.js';

/** Grok's tool kinds → funny's tool names. A kind left out is shown by its ACP fields. */
const TOOL_BY_KIND = new Map([
  ['read', 'Read'],
  ['edit', 'Edit'],
  ['write', 'Write'],
  ['list', 'Glob'],
  ['search', 'Grep'],
  ['execute', 'Bash'],
  ['plan', 'TodoWrite'],
  ['web_search', 'WebSearch'],
  ['web_fetch', 'WebFetch'],
  ['task', 'Task'],
  ['enter_plan', 'EnterPlanMode'],
  ['ask_user', 'AskUserQuestion'],
  ['exit_plan', 'ExitPlanMode'],
]);

const toolCallSchema = z.object({
  _meta: z.object({ 'x.ai/tool': z.object({ kind: z.string() }) }),
});
const rawInputSchema = z.looseObject({ variant: z.string() });
const useToolSchema = z.object({
  tool_name: z.string().regex(/^.+?__.+$/),
  tool_input: z.record(z.string(), z.json()).nullish(),
});
const listInputSchema = z.object({ target_directory: z.string() });
const turnMetaSchema = z.object({ totalTokens: z.number().positive() });

/** The outputs Grok sends without a `content` block, each as its text. */
const rawOutputSchema = z.union([
  z
    .object({ type: z.literal('MCP'), output: z.object({ OkayOutput: z.string() }) })
    .transform((raw) => raw.output.OkayOutput),
  z
    .object({ type: z.literal('ListDir'), Content: z.object({ content: z.string() }) })
    .transform((raw) => raw.Content.content),
  z
    .object({ TodosUpdated: z.object({ summary_for_prompt: z.string() }) })
    .transform((raw) => raw.TodosUpdated.summary_for_prompt),
]);

/** What Grok reads after a denied call, so that it goes on without it. */
const DENIED_MESSAGE = 'The user said no to this call. Continue without it.';

/** The permission modes in which funny asks before each command and edit. */
const ASKING_MODES: ReadonlySet<string | undefined> = new Set(['ask', 'confirmEdit']);

export class GrokACPProcess extends GenericACPProcess {
  private askPluginDir: string | null = null;

  constructor(options: ClaudeProcessOptions) {
    super(options, grokManifest);
  }

  protected override async runProcess(): Promise<void> {
    if (!ASKING_MODES.has(this.options.originalPermissionMode)) return super.runProcess();
    const plugin = await writeGrokAskPlugin();
    // Without the plugin the mode would not be held, so the agent does not start.
    if (plugin.isErr()) return Promise.reject(plugin.error);
    this.askPluginDir = plugin.value;
    try {
      await super.runProcess();
    } finally {
      await removeGrokAskPlugin(plugin.value);
    }
  }

  protected override launchArgs(args: readonly string[]): string[] {
    if (!this.askPluginDir) return [...args];
    // Options of `grok agent` go before its subcommand.
    return [...args.slice(0, -1), '--plugin-dir', this.askPluginDir, ...args.slice(-1)];
  }

  protected override async handleRequestPermission(
    params: ACPRequestPermissionRequest,
  ): Promise<ACPRequestPermissionResponse> {
    const response = await super.handleRequestPermission(params);
    const { outcome } = response;
    if (outcome.outcome !== 'selected') return response;
    const chosen = params.options.find((option) => option.optionId === outcome.optionId);
    if (!chosen?.kind.startsWith('reject')) return response;
    return { ...response, _meta: { followup_message: DENIED_MESSAGE } };
  }

  protected override extendClient(app: ACPClientApp): ACPClientApp {
    return app
      .onRequest(GROK_ASK_USER_METHOD, grokAskUserSchema, async ({ params }) => {
        const input = grokQuestionInput(params);
        return grokAnswer(
          params,
          await this.askOnCard(params.toolCallId, 'AskUserQuestion', input),
        );
      })
      .onRequest(GROK_EXIT_PLAN_METHOD, grokExitPlanSchema, async ({ params }) => {
        // A resumed session asks again for a plan left unanswered. The message
        // that resumed it is the answer, and the mode set next settles the plan.
        if (!this.turnRunning) throw new Error('The plan is answered by the next prompt');
        const input = { plan: params.planContent ?? '' };
        return grokPlanDecision(await this.askOnCard(params.toolCallId, 'ExitPlanMode', input));
      });
  }

  protected override readToolCall(update: Readonly<{ title?: string | null }>): ACPToolCallFields {
    const fields = readToolCallFields(update);
    const tagged = toolCallSchema.safeParse(update);
    const kind = tagged.success ? tagged.data._meta['x.ai/tool'].kind : undefined;
    const input = rawInputSchema.safeParse(fields.rawInput);
    if (input.success) {
      // `variant` is Grok's own tag for the shape of the input.
      const { variant: _variant, ...rawInput } = input.data;
      fields.rawInput = rawInput;
    }
    if (kind === 'use_tool') {
      const call = useToolSchema.safeParse(fields.rawInput);
      if (call.success) {
        return {
          ...fields,
          canonicalName: `mcp__${call.data.tool_name}`,
          rawInput: call.data.tool_input ?? {},
        };
      }
    }
    if (kind === 'list') {
      const list = listInputSchema.safeParse(fields.rawInput);
      if (list.success) fields.rawInput = { pattern: '*', path: list.data.target_directory };
    }
    return { ...fields, canonicalName: kind && TOOL_BY_KIND.get(kind) };
  }

  protected override providerToolOutput(update: ACPToolCallUpdateLike): string | undefined {
    if (update.content?.length) return extractACPToolOutput({ content: update.content }, '');
    const raw = rawOutputSchema.safeParse(update.rawOutput);
    return raw.success ? raw.data : undefined;
  }

  protected override contextTokensOf(meta: ACPMeta): number | undefined {
    const parsed = turnMetaSchema.safeParse(meta);
    return parsed.success ? parsed.data.totalTokens : undefined;
  }

  /** Grok logs each failed tool call on stderr too; the call's own card shows it. */
  protected override parseStderrError(raw: string): string | null {
    const lines = raw.split('\n').filter((line) => !line.includes('tool_error:'));
    return lines.length > 0 ? super.parseStderrError(lines.join('\n')) : null;
  }
}
