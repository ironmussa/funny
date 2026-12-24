import type { JsonObject } from '@funny/shared/json';

import type { TooltipCodeProps } from '@/components/ui/tooltip-code';

import { getCodeInput, type CodeInput } from './code-input';
import { formatInput, unwrapShellCommand } from './format-utils';
import { getMcpSummary, parseMcpToolName } from './mcp-tool';

/** An MCP call's code input, when the header's summary is that input's first line. */
export function mcpHeaderCode(
  summaryKey: string | undefined,
  codeInput: CodeInput | null,
): TooltipCodeProps | null {
  if (!codeInput?.language || codeInput.key !== summaryKey) return null;
  return { code: codeInput.code, language: codeInput.language };
}

/** The whole code a call's one-line header summary stands for; null when the summary is not code. */
export function getCallHeaderCode(
  call: { name: string; input: string | JsonObject } | undefined,
): TooltipCodeProps | null {
  if (!call) return null;
  const parsed = formatInput(call.input);
  const mcp = parseMcpToolName(call.name);
  if (mcp) return mcpHeaderCode(getMcpSummary(parsed, mcp)?.key, getCodeInput(parsed, mcp.tool));
  if (call.name !== 'Bash') return null;
  const command = getCodeInput({ command: parsed.command }, call.name)?.code;
  return command ? { code: unwrapShellCommand(command), language: 'bash' } : null;
}
