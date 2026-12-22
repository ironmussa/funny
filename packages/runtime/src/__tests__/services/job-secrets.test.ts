import { afterEach, expect, test } from 'bun:test';

import { jobRedaction, noteRunSecrets } from '../../services/job-secrets.js';

const job = { id: 'job-cut', threadId: 'thread-cut', userId: 'user-cut' };
const VALUE = 'secret-value-0123456789';

afterEach(() => noteRunSecrets(job.threadId, []));

test('output cut inside a value starts after it, wherever the cut falls', () => {
  noteRunSecrets(job.threadId, [{ name: 'TOKEN', value: VALUE }]);
  const { redactAfter, longest } = jobRedaction(job);
  expect(longest).toBe(VALUE.length);
  const log = Buffer.from(`é ${VALUE} after ${VALUE}`);
  const start = Buffer.byteLength('é ');
  for (let cut = 1; cut < VALUE.length; cut += 1) {
    expect(redactAfter(log, start + cut)).toBe(' after [secret:TOKEN]');
  }
  expect(redactAfter(log, start)).toBe('[secret:TOKEN] after [secret:TOKEN]');
});
