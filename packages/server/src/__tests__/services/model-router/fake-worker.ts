/**
 * Stands in for `worker.ts` in the engine's tests: no model, the same messages.
 * Its argument says how it behaves; the prompt says what each answer is.
 */
import { appendFileSync } from 'node:fs';

const argument = process.argv[2] ?? '';
// Only the first colon separates: a Windows path has one of its own.
const separator = argument.indexOf(':');
const mode = separator < 0 ? argument : argument.slice(0, separator);
const starts = separator < 0 ? '' : argument.slice(separator + 1);
if (starts) appendFileSync(starts, 'x');

if (mode === 'broken') {
  process.send?.({ kind: 'failed', message: 'no model' });
  process.exit(1);
}

process.on('message', (request: { id: number; prompt: string; pinned: boolean }) => {
  const { id, prompt } = request;
  if (prompt === 'hang') return;
  if (prompt === 'crash') process.exit(3);
  if (prompt === 'refuse') {
    process.send?.({ kind: 'refused', id, message: 'bad input' });
    return;
  }
  const secrets = process.env.FUNNY_TEST_SECRET ? 1 : 0;
  process.send?.({
    kind: 'verdict',
    id,
    verdict: { tier: request.pinned ? 'capable' : 'efficient', difficulty: secrets },
  });
});
process.on('disconnect', () => process.exit(0));
setTimeout(() => process.send?.({ kind: 'ready' }), mode === 'slow' ? 800 : 20);
