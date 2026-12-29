/** What a tool that asks the user for something printed: the request it made, or its refusal. */
import { parseMcpResult } from './mcp-tool';

function textOf(result: NonNullable<ReturnType<typeof parseMcpResult>>): string {
  return result.parts.map((part) => (part.kind === 'text' ? part.text : '')).join('\n');
}

/** The id on the tool's `<kind>: <id>` line, or null when it made no request. */
export function requestIdOf(
  output: string | undefined,
  kind: 'secret_request' | 'phone_request' | 'thread_request',
): string | null {
  if (!output) return null;
  const result = parseMcpResult(output);
  const match = new RegExp(`^${kind}: ([A-Za-z0-9_-]+)$`, 'm').exec(
    result ? textOf(result) : output,
  );
  return match?.[1] ?? null;
}

/** The refusal the tool printed when no request was made. */
export function refusalOf(output: string | undefined): string | null {
  const result = parseMcpResult(output);
  return result?.isError ? textOf(result) : null;
}
