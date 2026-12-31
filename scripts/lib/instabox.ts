// A small client of InstaBox's API (https://instabox.sh/docs) for the scripts
// that borrow a machine for one job. The sandbox threads of the product use the
// provider of `packages/sandbox` instead: it installs a runner, this does not.

const BASE_URL = 'https://api.instabox.sh';
/** InstaBox kills a command that runs longer. */
export const MAX_EXEC_SECONDS = 600;
/** The exit code of a run that InstaBox did not carry to its end (`EX_TEMPFAIL`). */
export const NOT_RUN = 75;

/** Set by who reads the steps of a remote run (`machineStepLine`): they are not for people. */
export const MACHINE_STEPS_VAR = 'FUNNY_TEST_MACHINE_STEPS';
const TRIES = 5;
/** A request that got no whole answer by then never will: a caller may do its work elsewhere. */
const REQUEST_TIMEOUT_MS = 5 * 60_000;
/** The same for an operation of InstaBox, such as starting a machine. */
const OPERATION_TIMEOUT_MS = 10 * 60_000;

/** Throws once an operation that began now has taken too long. */
function deadline(what: string): () => void {
  const end = Date.now() + OPERATION_TIMEOUT_MS;
  return () => {
    if (Date.now() > end) throw new Error(`InstaBox did not finish in time: ${what}`);
  };
}

const anySignal = (...signals: (AbortSignal | undefined)[]) =>
  AbortSignal.any(signals.filter((signal) => signal !== undefined));

export interface Snapshot {
  id: string;
  name?: string;
  status: string;
  createdAt?: string;
}

interface AnswerError {
  code?: string;
  message?: string;
  retryable?: boolean;
  retryAfterSeconds?: number;
}

/** The parts of InstaBox's JSON answers that the scripts read. */
interface Answer {
  id?: string;
  state?: string;
  status?: string;
  error?: AnswerError | null;
  runtime?: { ready?: boolean };
  snapshots?: Snapshot[];
}

interface Output {
  data: string;
}

export interface ExecExit {
  exitCode: number;
  timedOut?: boolean;
  oomKilled?: boolean;
}

export type CreateMachine = {
  name: string;
  snapshotId?: string;
  vcpus: number;
  memMiB: number;
  /** InstaBox deletes the machine then, even when this computer is off. */
  deleteAfterSeconds: number;
  autoSuspendAfterSeconds?: number;
};

/** The body of a request: flat fields. */
type Fields = Readonly<Record<string, string | number | boolean | undefined>>;

export interface TakenEvents {
  events: StreamEvent[];
  rest: string;
}

export interface StreamEvent {
  event: string;
  data: string;
}

/** The complete server-sent events of `buffer`, and the text left for the next chunk. */
export function takeEvents(buffer: string): TakenEvents {
  const blocks = buffer.replaceAll('\r\n', '\n').split('\n\n');
  const rest = blocks.pop() ?? '';
  const events = blocks.flatMap((block) => {
    const lines = block.split('\n');
    const field = (name: string) =>
      lines.filter((l) => l.startsWith(`${name}:`)).map((l) => l.slice(name.length + 1).trim());
    const [event] = field('event');
    return event ? [{ event, data: field('data').join('\n') }] : [];
  });
  return { events, rest };
}

/**
 * Hands `write` whole lines, each through `rewrite`: a chunk may end anywhere.
 * `end` writes what is left without a line break.
 */
export function lineWriter(write: (text: string) => void, rewrite: (line: string) => string) {
  let rest = '';
  return {
    push(text: string): void {
      const all = rest + text;
      const cut = all.lastIndexOf('\n') + 1;
      rest = all.slice(cut);
      if (cut > 0) write(rewrite(all.slice(0, cut)));
    },
    end(): void {
      if (rest) write(rewrite(rest));
      rest = '';
    },
  };
}

export class InstaboxError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(`InstaBox ${status} ${code}: ${message}`);
  }
}

async function errorOf(res: Response): Promise<{ error: InstaboxError; waitMs: number | null }> {
  // A proxy on the way may answer something that is not JSON.
  const body: Answer = await res.json().catch(() => ({}));
  const {
    code = 'unknown',
    message = res.statusText,
    retryable,
    retryAfterSeconds,
  } = body.error ?? {};
  return {
    error: new InstaboxError(res.status, code, message),
    waitMs: retryable ? Math.min(retryAfterSeconds ?? 2, 30) * 1000 : null,
  };
}

export class Instabox {
  private readonly ids = new Map<string, string>();

  constructor(
    private readonly apiKey: string,
    private readonly signal?: AbortSignal,
  ) {}

  /** Sends a request, and again when InstaBox says that the same one may work later. */
  private async send(
    method: string,
    path: string,
    init: RequestInit = {},
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('X-API-Key', this.apiKey);
    // The same key in every try: a create that did go through is not repeated.
    headers.set('Idempotency-Key', crypto.randomUUID());
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(`${BASE_URL}${path}`, {
        ...init,
        signal: anySignal(init.signal ?? this.signal, AbortSignal.timeout(timeoutMs)),
        method,
        headers,
      });
      if (res.ok) return res;
      const { error, waitMs } = await errorOf(res);
      if (waitMs === null || attempt === TRIES) throw error;
      await Bun.sleep(waitMs);
    }
  }

  private async json(method: string, path: string, body?: Fields): Promise<Answer> {
    const res = await this.send(method, path, {
      body: body && JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    });
    const answer: Answer = await res.json();
    return answer;
  }

  /** A machine's id: only some routes take its name, and the others answer 404. */
  private async idOf(name: string, signal?: AbortSignal): Promise<string> {
    const known = this.ids.get(name);
    if (known) return known;
    const res = await this.send('GET', `/v1/machines/${name}`, signal && { signal });
    const { id }: Answer = await res.json();
    if (!id) throw new Error(`InstaBox gave no id for the machine ${name}`);
    this.ids.set(name, id);
    return id;
  }

  private async finish(operation: Answer): Promise<void> {
    let current = operation;
    const checkTime = deadline('an operation');
    while (current.state !== 'succeeded') {
      if (current.state === 'failed') {
        throw new Error(
          `InstaBox operation failed: ${current.error?.message ?? 'no reason given'}`,
        );
      }
      checkTime();
      current = await this.json('GET', `/v1/operations/${operation.id}?wait=25s`);
    }
  }

  /** Creates a machine and waits until it takes commands. */
  async create(request: CreateMachine): Promise<void> {
    await this.finish(await this.json('POST', '/v1/machines', request));
    const checkTime = deadline('starting a machine');
    while ((await this.json('GET', `/v1/machines/${request.name}`)).runtime?.ready === false) {
      checkTime();
      await Bun.sleep(300);
    }
  }

  async stop(machine: string): Promise<void> {
    await this.finish(await this.json('POST', `/v1/machines/${await this.idOf(machine)}/stop`, {}));
  }

  /** Deletes a machine; one that is already gone is fine. Not cancelled by the signal. */
  async remove(machine: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        const signal = AbortSignal.timeout(30_000);
        const id = await this.idOf(machine, signal);
        await this.send('DELETE', `/v1/machines/${id}`, {
          signal,
          headers: { 'X-Confirm-Delete': id },
        });
        this.ids.delete(machine);
        return;
      } catch (error) {
        if (error instanceof InstaboxError && error.status === 404) return;
        // Still being created or stopped: a machine runs one operation at a time.
        const isBusy = error instanceof InstaboxError && error.code === 'operation_conflict';
        if (!isBusy || attempt === 20) throw error;
        await Bun.sleep(2_000);
      }
    }
  }

  /** Deletes a snapshot; machines made from it go on. One that is already gone is fine. */
  async removeSnapshot(id: string): Promise<void> {
    try {
      await this.send('DELETE', `/v1/snapshots/${id}`, { headers: { 'X-Confirm-Delete': id } });
    } catch (error) {
      if (!(error instanceof InstaboxError && error.status === 404)) throw error;
    }
  }

  async snapshots(): Promise<Snapshot[]> {
    return (await this.json('GET', '/v1/snapshots')).snapshots ?? [];
  }

  /** Saves a stopped machine and waits until machines can start from the snapshot. */
  async saveSnapshot(machine: string, name: string): Promise<void> {
    const { id } = await this.json('POST', `/v1/machines/${await this.idOf(machine)}/snapshots`, {
      name,
    });
    const checkTime = deadline('saving a snapshot');
    for (;;) {
      checkTime();
      const { status } = await this.json('GET', `/v1/snapshots/${id}`);
      if (status === 'ready') return;
      if (status === 'failed') throw new Error(`InstaBox could not save the snapshot ${name}`);
      await Bun.sleep(3_000);
    }
  }

  async upload(machine: string, path: string, body: Blob | string): Promise<void> {
    const query = new URLSearchParams({ path, parents: 'true' });
    await this.send('PUT', `/v1/machines/${await this.idOf(machine)}/files?${query}`, {
      body,
      headers: { 'Content-Type': 'application/octet-stream' },
    });
  }

  /** The text of a file, or null when the machine does not have it. */
  async readText(machine: string, path: string): Promise<string | null> {
    try {
      const query = new URLSearchParams({ path });
      return await (
        await this.send('GET', `/v1/machines/${await this.idOf(machine)}/files/content?${query}`)
      ).text();
    } catch (error) {
      if (error instanceof InstaboxError && error.status === 404) return null;
      throw error;
    }
  }

  /**
   * Runs a command and writes its output here as it comes, through `rewrite`.
   * Cancelling it kills the command.
   */
  async exec(
    machine: string,
    cmd: string,
    cwd?: string,
    rewrite: (text: string) => string = (text) => text,
  ): Promise<ExecExit> {
    const stdout = lineWriter((text) => process.stdout.write(text), rewrite);
    const stderr = lineWriter((text) => process.stderr.write(text), rewrite);
    try {
      return await this.follow(machine, cmd, cwd, { stdout, stderr });
    } finally {
      stdout.end();
      stderr.end();
    }
  }

  private async follow(
    machine: string,
    cmd: string,
    cwd: string | undefined,
    { stdout, stderr }: Record<'stdout' | 'stderr', ReturnType<typeof lineWriter>>,
  ): Promise<ExecExit> {
    const res = await this.send(
      'POST',
      `/v1/machines/${await this.idOf(machine)}/exec`,
      {
        body: JSON.stringify({ cmd, cwd, timeoutSeconds: MAX_EXEC_SECONDS }),
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      },
      (MAX_EXEC_SECONDS + 60) * 1000,
    );
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of res.body ?? []) {
      const { events, rest } = takeEvents(buffer + decoder.decode(chunk, { stream: true }));
      buffer = rest;
      for (const { event, data } of events) {
        if (event === 'exit') {
          const exit: ExecExit = JSON.parse(data);
          return exit;
        }
        if (event === 'error') throw new Error(`InstaBox lost the command: ${data}`);
        const stream = event === 'stderr' ? stderr : stdout;
        const output: Output = JSON.parse(data);
        stream.push(output.data);
      }
    }
    throw new Error('InstaBox closed the output before the command ended');
  }
}
