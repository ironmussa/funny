import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { GrpcEventReplayStore } from '../../services/grpc-event-replay-store.js';
import { GrpcOperationOutbox } from '../../services/grpc-operation-outbox.js';

const roots: string[] = [];
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);
const modes = (dir: string) => new Set(readdirSync(dir).map((name) => mode(join(dir, name))));

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'funny-private-db-'));
  roots.push(root);
  return root;
}

describe.if(process.platform !== 'win32')('runner-local databases', () => {
  test('every file, the write-ahead log included, is the owner’s alone from the start', () => {
    const umask = process.umask(0o022);
    try {
      const dir = join(tempRoot(), 'data');
      const outbox = new GrpcOperationOutbox(join(dir, 'runner-grpc-outbox.db'));
      const replay = new GrpcEventReplayStore(join(dir, 'runner-grpc-events.db'));
      outbox.enqueue({ idempotencyKey: 'k', operationKind: 'x', payload: { token: 'secret' } });

      expect(readdirSync(dir)).toContain('runner-grpc-outbox.db-wal');
      expect(modes(dir)).toEqual(new Set(['600']));
      expect(mode(dir)).toBe('700');
      outbox.close();
      replay.close();
    } finally {
      process.umask(umask);
    }
  });

  test('files an older runner left readable are closed when they are opened', () => {
    const dir = tempRoot();
    const path = join(dir, 'runner-grpc-outbox.db');
    for (const file of [path, `${path}-wal`]) {
      writeFileSync(file, '');
      chmodSync(file, 0o644);
    }
    const outbox = new GrpcOperationOutbox(path);
    expect(modes(dir)).toEqual(new Set(['600']));
    outbox.close();
  });
});
