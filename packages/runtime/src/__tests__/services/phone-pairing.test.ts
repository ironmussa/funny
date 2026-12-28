/** Connecting a phone over Wi-Fi (openspec `device-connect-phone`, D2 and D3). */
import { afterEach, beforeEach, describe, expect, test, vi } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { delimiter, join } from 'path';

import type { PhonePairingState } from '@funny/shared/phone-connect';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import {
  type ConnectedDevice,
  type DeviceToolError,
  runAdb,
  type RunAdbOptions,
} from '../../services/device-automation/device-adb.js';
import { createPhonePairing } from '../../services/device-automation/phone-pairing.js';

const failed = (message: string): DeviceToolError => ({ code: 'command-failed', message });

async function until(what: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!what()) {
    if (Date.now() > deadline) throw new Error('It did not happen in time');
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

/** A phone and the adb that talks to it. */
class FakePhone {
  announced: string[] = [];
  devices: ConnectedDevice[] = [];
  /** What the phone accepts; null accepts anything. */
  password: string | null = null;
  calls: Array<{ args: string[]; options: RunAdbOptions }> = [];
  ended: string[] = [];
  /** Hold `adb pair` until its signal aborts. */
  hangs = false;
  aborted = 0;
  /** It comes online by itself once paired, as adb does in most setups. */
  selfConnects = true;

  adb = (args: string[], options: RunAdbOptions = {}): ResultAsync<string, DeviceToolError> => {
    this.calls.push({ args, options });
    if (args[0] === 'mdns') return okAsync(this.announced.join('\n'));
    if (args[0] === 'connect') {
      if (args[1] === '192.168.1.5:41235') this.online(args[1]);
      return okAsync(`connected to ${args[1]}`);
    }
    if (this.hangs) {
      return ResultAsync.fromPromise(
        new Promise<string>((_, reject) => {
          options.signal?.addEventListener('abort', () => {
            this.aborted++;
            reject(new Error('aborted'));
          });
        }),
        () => failed('aborted'),
      );
    }
    if (args[1] !== '192.168.1.5:37123') return errAsync(failed('error: protocol fault'));
    if (this.password !== null && options.secretInput !== this.password) {
      return okAsync('Enter pairing code: Failed: Wrong password or connection was dropped.');
    }
    if (this.selfConnects) this.online('adb-R58M1-Ab1cd2._adb-tls-connect._tcp');
    return okAsync(
      'Enter pairing code: Successfully paired to 192.168.1.5:37123 [guid=adb-R58M1-Ab1cd2]',
    );
  };

  online(serial: string) {
    this.devices = [{ serial, state: 'device', model: 'Pixel_8', isEmulator: false }];
  }

  /** The phone's camera reads the code: it announces the name it holds. */
  scan(qr: string) {
    const [, name, password] = /^WIFI:T:ADB;S:([^;]+);P:([^;]+);;$/.exec(qr) ?? [];
    this.password = password ?? null;
    this.announced = [`${name}\t_adb-tls-pairing._tcp\t192.168.1.5:37123`];
  }

  pairing(timings = {}) {
    return createPhonePairing({
      installed: () => true,
      adb: this.adb,
      devices: () => okAsync(this.devices),
      onEnded: (method, result) => this.ended.push(`${method} ${result}`),
      timings: {
        expiryMs: 1_500,
        pollMs: 2,
        connectMs: 60,
        selfConnectMs: 10,
        ...timings,
      },
    });
  }

  commands = (name: string) => this.calls.filter(({ args }) => args[0] === name);
}

describe('phone pairing', () => {
  let phone: FakePhone;
  let pairing: ReturnType<FakePhone['pairing']>;
  const view = async (user = 'u1') => (await pairing.overview(user)).pairing;
  const start = async (body: Parameters<typeof pairing.start>[1], user = 'u1') =>
    (await pairing.start(user, body))._unsafeUnwrap();
  /** Waits for the user's pairing to be in `state`. */
  const reaches = async (state: PhonePairingState) => {
    const deadline = Date.now() + 2_000;
    for (;;) {
      const now = await view();
      if (now?.state === state) return now;
      if (Date.now() > deadline) throw new Error(`Still ${now?.state}, not ${state}`);
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  };
  const code = { method: 'code', address: '192.168.1.5:37123', code: '123456' } as const;

  beforeEach(() => {
    phone = new FakePhone();
    pairing = phone.pairing();
  });

  test('a scanned QR code pairs and connects the phone', async () => {
    const started = await start({ method: 'qr' });
    expect(started.pairing).toMatchObject({ method: 'qr', state: 'waiting' });
    phone.scan(started.qr!);
    expect(await reaches('connected')).toMatchObject({
      id: started.pairing.id,
      serial: 'adb-R58M1-Ab1cd2._adb-tls-connect._tcp',
      model: 'Pixel_8',
    });
    expect(phone.ended).toEqual(['qr connected']);
  });

  test('the password goes by standard input, and only the start tells it', async () => {
    const { qr } = await start({ method: 'qr' });
    phone.scan(qr!);
    await reaches('connected');
    const secret = phone.password!;
    expect(secret).toHaveLength(24);
    expect(phone.commands('pair')[0].options.secretInput).toBe(secret);
    expect(phone.calls.flatMap(({ args }) => args).join(' ')).not.toContain(secret);
    expect(JSON.stringify(await pairing.overview('u1'))).not.toContain(secret);
  });

  test('another phone that shows a code is not taken for the scan', async () => {
    phone.announced = ['adb-OTHER\t_adb-tls-pairing._tcp\t192.168.1.9:40000'];
    await start({ method: 'qr' });
    await until(() => phone.commands('mdns').length > 3);
    expect((await view())?.state).toBe('waiting');
    expect(phone.commands('pair')).toHaveLength(0);
    pairing.cancel('u1', (await view())!.id);
  });

  test('a typed code pairs with the address given', async () => {
    phone.password = '123456';
    await start(code);
    expect((await reaches('connected')).model).toBe('Pixel_8');
  });

  test('a wrong code fails, and another one can be tried', async () => {
    phone.password = '654321';
    await start(code);
    expect((await reaches('failed')).failure).toBe('rejected');
    await start({ ...code, code: '654321' });
    await reaches('connected');
    expect(phone.ended).toEqual(['code failed', 'code connected']);
  });

  test('an address nothing answers at is not a wrong code', async () => {
    await start({ ...code, address: '192.168.1.77:37123' });
    expect((await reaches('failed')).failure).toBe('unreachable');
  });

  test('a phone adb does not connect to by itself is connected where it announces', async () => {
    phone.selfConnects = false;
    phone.announced = ['adb-R58M1-Ab1cd2\t_adb-tls-connect._tcp\t192.168.1.5:41235'];
    await start(code);
    expect((await reaches('connected')).serial).toBe('192.168.1.5:41235');
  });

  test('a phone the network hides is connected at the address given', async () => {
    phone.selfConnects = false;
    await start({ ...code, connectAddress: '192.168.1.5:41235' });
    expect((await reaches('connected')).serial).toBe('192.168.1.5:41235');
  });

  test('paired and never online is a failure, not a success', async () => {
    phone.selfConnects = false;
    phone.devices = [
      { serial: '192.168.1.5:41235', state: 'offline', isEmulator: false },
      { serial: 'R58M-OTHER', state: 'device', isEmulator: false },
    ];
    await start(code);
    expect((await reaches('failed')).failure).toBe('not-connected');
  });

  test('a QR code nobody scans expires, and a late scan does nothing', async () => {
    pairing = phone.pairing({ expiryMs: 30 });
    const { qr } = await start({ method: 'qr' });
    await reaches('expired');
    phone.scan(qr!);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(phone.commands('pair')).toHaveLength(0);
    expect((await view())?.state).toBe('expired');
  });

  test('cancelling ends the running adb', async () => {
    phone.hangs = true;
    const started = await start(code);
    await until(() => phone.commands('pair').length === 1);
    expect(pairing.cancel('u1', started.pairing.id)).toBe(true);
    await until(() => phone.aborted === 1);
    expect((await view())?.state).toBe('cancelled');
    // Cancelling again changes and counts nothing.
    expect(pairing.cancel('u1', started.pairing.id)).toBe(true);
    expect(phone.ended).toEqual(['code cancelled']);
  });

  test('a second pairing replaces the first, whose code no longer works', async () => {
    const first = await start({ method: 'qr' });
    const second = await start({ method: 'qr' });
    expect(phone.ended).toEqual(['qr cancelled']);
    phone.scan(first.qr!);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(phone.commands('pair')).toHaveLength(0);
    // The first dialog closes late: the second pairing goes on.
    expect(pairing.cancel('u1', first.pairing.id)).toBe(false);
    phone.scan(second.qr!);
    await reaches('connected');
  });

  test('a user neither sees nor cancels another user’s pairing', async () => {
    const started = await start({ method: 'qr' });
    expect(await view('u2')).toBeNull();
    expect(pairing.cancel('u2', started.pairing.id)).toBe(false);
    await start({ method: 'qr' }, 'u2');
    expect((await view())?.state).toBe('waiting');
    pairing.cancel('u1', started.pairing.id);
    pairing.cancel('u2', (await view('u2'))!.id);
  });
});

/** `runAdb` on a stand-in for the binary: what the child gets, and when it ends. */
describe.skipIf(process.platform === 'win32')('runAdb with a secret', () => {
  const path = process.env.PATH;
  let dir: string;
  const install = (script: string) => {
    const file = join(dir, 'adb');
    writeFileSync(file, `#!/bin/sh\n${script}\n`);
    chmodSync(file, 0o755);
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'funny-adb-'));
    process.env.PATH = `${dir}${delimiter}${path}`;
  });
  afterEach(() => {
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  });

  test('adb reads it from standard input, not from its arguments', async () => {
    install('read code; echo "args=$* code=$code"');
    const out = await runAdb(['pair', '192.168.1.5:1'], { secretInput: '123456' });
    expect(out._unsafeUnwrap().trim()).toBe('args=pair 192.168.1.5:1 code=123456');
  });

  test('an error that repeats it is told without it', async () => {
    install('read code; echo "bad $code" >&2; exit 1');
    const out = await runAdb(['pair', '192.168.1.5:1'], { secretInput: '123456' });
    expect(out._unsafeUnwrapErr().message).toBe('bad [secret]');
  });

  test('an adb that exits without reading it does not break the runner', async () => {
    install('exit 1');
    expect((await runAdb(['pair', 'x'], { secretInput: '123456' })).isErr()).toBe(true);
  });

  test('aborting ends the child', async () => {
    const pidFile = join(dir, 'pid');
    install(`echo $$ > "${pidFile}"; exec sleep 30`);
    const abort = new AbortController();
    const running = runAdb(['pair', 'x'], { signal: abort.signal });
    await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim() !== '');
    const pid = Number(readFileSync(pidFile, 'utf8'));
    abort.abort();
    expect((await running).isErr()).toBe(true);
    await until(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    });
  });
});

afterEach(() => vi.restoreAllMocks());
