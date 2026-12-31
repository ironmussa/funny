import { expect, spyOn, test } from 'bun:test';

import { Instabox, lineWriter, takeEvents } from '../lib/instabox';
import {
  imagesOf,
  looksSecret,
  parseOptions,
  planSync,
  setupAfter,
  setupFor,
  toLocalPaths,
  untouched,
} from '../remote-test';

test('only what differs is sent, and what is gone here is deleted there', () => {
  const sync = planSync(
    { same: '-1', edited: '-2', added: '-3' },
    { same: '-1', edited: '-9', gone: '-4' },
  );
  expect(sync).toEqual({ changed: ['edited', 'added'], deleted: ['gone'] });
});

test('a machine installs or builds again only when the sync touched what that reads', () => {
  expect(setupAfter({ changed: ['packages/client/src/a.ts'], deleted: [] })).toEqual([]);
  expect(setupAfter({ changed: ['packages/client/package.json'], deleted: [] })).toEqual([
    'bun install --frozen-lockfile',
  ]);
  expect(setupAfter({ changed: [], deleted: ['packages/native-git/src/lib.rs'] })).toEqual([
    'bun run build:native',
  ]);
});

test('Rust is built only for a command that may use it, and stays pending otherwise', () => {
  const pending = ['bun install --frozen-lockfile', 'bun run build:native'];
  const withoutRust = ['bun install --frozen-lockfile'];
  expect(setupFor('bun run --cwd packages/client test', pending)).toEqual(withoutRust);
  expect(setupFor('bun run --cwd packages/server test src/__tests__/a.test.ts', pending)).toEqual(
    withoutRust,
  );
  for (const command of [
    'bun run --cwd packages/core test',
    'bun run --cwd packages/runtime test',
    'bun run --cwd packages/client test && bun run --cwd packages/core test',
    'bun test',
  ]) {
    expect(setupFor(command, pending)).toEqual(pending);
  }
});

const NOW = Date.parse('2027-01-20T00:00:00Z');
const image = (name: string, daysOld: number, status = 'ready') => ({
  ...{ id: name, name: `funny-tests-${name}`, status },
  createdAt: new Date(NOW - daysOld * 24 * 3600 * 1000).toISOString(),
});
const ids = (snapshots: { id: string }[]) => snapshots.map(({ id }) => id);

test('a run starts from the newest ready image of its base, renewed after a week', () => {
  const found = imagesOf(
    [image('aa-1', 9), image('aa-2', 6), image('bb-1', 1), image('aa-3', 0, 'pending')],
    'aa',
    NOW,
  );
  expect(found.current?.id).toBe('aa-2');
  expect(found.isOld).toBe(false);
  expect(imagesOf([image('aa-1', 8)], 'aa', NOW).isOld).toBe(true);
  expect(imagesOf([image('bb-1', 1)], 'aa', NOW)).toEqual({ isOld: false, replaced: [] });
});

test('a new image replaces the older ones of its base, and spares what others use', () => {
  const runner = { ...image('x', 90), id: 'runner', name: 'funny-runner-abc' };
  const { replaced } = imagesOf(
    [image('aa-2', 0), image('aa-1', 8), image('bb-1', 8), image('cc-1', 15), runner],
    'aa',
    NOW,
  );
  expect(ids(replaced)).toEqual(['aa-1', 'cc-1']);
});

test('untracked files named like credentials are left out', () => {
  const names = [
    '.env.local',
    'a/server.pem',
    'id_ed25519',
    'my-credentials.json',
    'src/token.ts',
    'a.test.ts',
  ];
  expect(names.filter(looksSecret)).toEqual(names.slice(0, 4));
});

test('an event cut between two chunks is read once it is whole', () => {
  const first = takeEvents(': ping\n\nevent: stdout\ndata: {"data":"a\\n"}\n\nevent: ex');
  expect(first.events).toEqual([{ event: 'stdout', data: '{"data":"a\\n"}' }]);
  expect(takeEvents(`${first.rest}it\ndata: {"exitCode":0}\n\n`).events).toEqual([
    { event: 'exit', data: '{"exitCode":0}' },
  ]);
});

test('a failure names the file of this checkout, also when its path comes in two chunks', () => {
  const written: string[] = [];
  const output = lineWriter(
    (text) => written.push(text),
    (text) => toLocalPaths(text, '/home/me/funny'),
  );
  output.push('at /data/fun');
  expect(written).toEqual([]);
  output.push('ny/packages/a.test.ts:4\n/data/funny-sync/x');
  output.end();
  expect(written.join('')).toBe('at /home/me/funny/packages/a.test.ts:4\n/data/funny-sync/x');
});

test('the command line', () => {
  expect(parseOptions([])).toMatchObject({ action: 'run', isKept: false });
  expect(parseOptions(['--keep', '--', 'bun', 'test', 'a'])).toMatchObject({
    ...{ command: 'bun test a', isKept: true },
  });
  // Bun removes the `--` of `bun scripts/remote-test.ts -- bun test a`.
  expect(parseOptions(['bun', 'test', '--bail']).command).toBe('bun test --bail');
  expect(() => parseOptions(['rm', '../other'])).toThrow();
  expect(() => parseOptions(['--nope'])).toThrow();
});

test('several arguments keep their limits; a single one is a shell command', () => {
  const command = (...argv: string[]) => parseOptions(['--', ...argv]).command;
  expect(command('bun', 'test', '-t', 'two words', './a.test.ts')).toBe(
    "bun test -t 'two words' ./a.test.ts",
  );
  expect(command("bun test -t 'two words' && echo ok")).toBe("bun test -t 'two words' && echo ok");
});

test('a file that a command changed or deleted on a kept machine is sent again', () => {
  const manifest = { same: '-1', edited: '-2', deleted: '-3' };
  const remote = untouched(manifest, ['same', 'edited', 'made-there'], ['edited', 'made-there']);
  expect(planSync(manifest, remote)).toEqual({ changed: ['edited', 'deleted'], deleted: [] });
});

test('an operation that InstaBox never finishes ends with an error', async () => {
  let now = 0;
  const clock = spyOn(Date, 'now').mockImplementation(() => (now += 60_000));
  const fetched = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(async () => Response.json({ id: 'op', state: 'running' }), {
      preconnect: () => {},
    }),
  );
  try {
    const box = new Instabox('key');
    const request = { name: 'm', vcpus: 8, memMiB: 1, deleteAfterSeconds: 1 };
    await expect(box.create(request)).rejects.toThrow('did not finish in time');
  } finally {
    fetched.mockRestore();
    clock.mockRestore();
  }
});

test('a machine is deleted by its id: InstaBox answers 404 to its name, as if it were gone', async () => {
  const deleted: string[] = [];
  const fetched = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const path = new URL(String(input)).pathname;
        if (init?.method === 'DELETE') deleted.push(path);
        return Response.json({ id: 'm_abc' });
      },
      { preconnect: () => {} },
    ),
  );
  try {
    await new Instabox('key').remove('funny-test-1');
  } finally {
    fetched.mockRestore();
  }
  expect(deleted).toEqual(['/v1/machines/m_abc']);
});
