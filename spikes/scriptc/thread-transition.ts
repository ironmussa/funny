// fallow-ignore-file unused-file -- a scriptc build entry, run by hand (see README.md)
import type { ThreadStatus } from '../../packages/shared/src/primitives.ts';
// Phase 1 spike: a native binary of the thread state machine.
// `thread-transition <from> <EVENT> [status]` prints the transition as JSON;
// `thread-transition --bench <n>` resolves n transitions and prints the time.
import {
  isThreadStatusWriteModelled,
  resolveThreadTransition,
} from '../../packages/shared/src/thread-machine.ts';
import type { ThreadEvent } from '../../packages/shared/src/thread-machine.ts';

const STATUSES: ThreadStatus[] = [
  'setting_up',
  'idle',
  'pending',
  'running',
  'completed',
  'failed',
  'stopped',
  'interrupted',
  'waiting',
];
const EVENTS: ThreadEvent[] = [
  { type: 'START' },
  { type: 'COMPLETE' },
  { type: 'FAIL' },
  { type: 'WAIT' },
  { type: 'STOP' },
  { type: 'FOLLOW_UP' },
];

const args = process.argv.slice(2);
if (args[0] === '--bench') {
  const n = Number(args[1] ?? '100000');
  const t0 = performance.now();
  let accepted = 0;
  for (let i = 0; i < n; i++) {
    const r = resolveThreadTransition(STATUSES[i % STATUSES.length], EVENTS[i % EVENTS.length]);
    if (r.accepted) accepted++;
  }
  let modelled = 0;
  for (const a of STATUSES)
    for (const b of STATUSES) if (isThreadStatusWriteModelled(a, b)) modelled++;
  process.stdout.write(
    `${JSON.stringify({ n, accepted, modelled, ms: Math.round(performance.now() - t0) })}\n`,
  );
} else {
  const [from, type, status] = args;
  // SAFETY: a spike CLI; resolveThreadTransition treats an unknown status as
  // 'pending' and refuses an event the machine does not have.
  const event = (type === 'SET_STATUS' ? { type, status } : { type }) as ThreadEvent;
  // SAFETY: as above, an unknown status resolves as 'pending'.
  process.stdout.write(`${JSON.stringify(resolveThreadTransition(from as ThreadStatus, event))}\n`);
}
