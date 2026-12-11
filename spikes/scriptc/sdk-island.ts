// fallow-ignore-file unused-file -- a scriptc build entry, run by hand (see README.md)
// Phase 3 spike: the Claude Agent SDK as a Node island inside a native binary.
import { query } from '@anthropic-ai/claude-agent-sdk';

const prompt = process.argv[2] ?? 'Reply with exactly: pong';
const t0 = performance.now();
const q = query({ prompt, options: { model: 'haiku', maxTurns: 1, allowedTools: [] } });
let text = '';
let kind = '';
for await (const message of q) {
  if (message.type === 'result') {
    kind = message.subtype;
    if (message.subtype === 'success') text = message.result;
  }
}
process.stdout.write(`${JSON.stringify({ kind, text, ms: Math.round(performance.now() - t0) })}\n`);
