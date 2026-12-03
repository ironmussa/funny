/** What a `funny_request_secret` call printed: the request it made, or its refusal. */
import { parseMcpResult } from './mcp-tool';

/** The request id the tool printed (`secret_request: <id>`), or null. */
export function secretRequestIdOf(output: string | undefined): string | null {
  if (!output) return null;
  const result = parseMcpResult(output);
  const text = result
    ? result.parts.map((part) => (part.kind === 'text' ? part.text : '')).join('\n')
    : output;
  const match = text.match(/^secret_request: ([A-Za-z0-9_-]+)$/m);
  return match ? match[1] : null;
}

/** The refusal the tool printed when no request was made. */
export function refusalOf(output: string | undefined): string | null {
  const result = parseMcpResult(output);
  if (!result?.isError) return null;
  return result.parts.map((part) => (part.kind === 'text' ? part.text : '')).join('\n');
}
