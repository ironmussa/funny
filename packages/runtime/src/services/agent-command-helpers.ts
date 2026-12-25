import { randomBytes } from 'crypto';
import { chmod, mkdir, writeFile } from 'fs/promises';

const isWindows = process.platform === 'win32';

function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

function commandWrapper(scriptPath: string): string {
  if (isWindows) {
    return `@echo off\r\nsetlocal\r\nset BUN_BE_BUN=1\r\n"${process.execPath}" "${scriptPath}" %*\r\n`;
  }
  return `#!/bin/sh\nBUN_BE_BUN=1 exec ${shellQuote(process.execPath)} ${shellQuote(scriptPath)} "$@"\n`;
}

export function createEnsureCommand(
  binDir: string,
  scriptPath: string,
  commandPath: string,
  script: string,
): () => Promise<void> {
  let ready: Promise<void> | null = null;
  return () => {
    ready ??= (async () => {
      await mkdir(binDir, { recursive: true });
      await writeFile(scriptPath, script, { mode: 0o644 });
      await writeFile(commandPath, commandWrapper(scriptPath), { mode: 0o755 });
      if (!isWindows) await chmod(commandPath, 0o755);
    })().catch((error) => {
      ready = null;
      throw error;
    });
    return ready;
  };
}

export interface CommandGrant {
  threadId: string;
  userId: string;
}

export class CommandGrantMap {
  private readonly grants = new Map<string, CommandGrant>();
  private readonly tokenByThread = new Map<string, string>();

  constructor(private readonly onRevoke: (threadId: string) => void) {}

  tokenFor(grant: CommandGrant): string {
    let token = this.tokenByThread.get(grant.threadId);
    if (!token || this.grants.get(token)?.userId !== grant.userId) {
      this.onRevoke(grant.threadId);
      token = randomBytes(32).toString('base64url');
      this.tokenByThread.set(grant.threadId, token);
    }
    this.grants.set(token, grant);
    return token;
  }

  resolve(bearerToken: string | undefined): CommandGrant | undefined {
    return bearerToken ? this.grants.get(bearerToken) : undefined;
  }

  revoke(threadId: string): void {
    const token = this.tokenByThread.get(threadId);
    if (token) {
      this.grants.delete(token);
      this.tokenByThread.delete(threadId);
    }
  }
}
