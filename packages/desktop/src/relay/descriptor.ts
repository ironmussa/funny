import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { z } from 'zod';

import { RELAY_DESCRIPTOR_FILENAME, type RelayDescriptor } from './types.js';

const relayDescriptorSchema = z.object({
  version: z.literal(1),
  instanceId: z.string().min(1),
  pid: z.number().int().positive(),
  endpoint: z.string().url(),
  port: z.number().int().min(1).max(65535),
  token: z.string().min(32),
  startedAt: z.string().min(1),
});

export function resolveRelayDescriptorPath(dataDir: string): string {
  return join(dataDir, RELAY_DESCRIPTOR_FILENAME);
}

export function writeRelayDescriptor(dataDir: string, descriptor: RelayDescriptor): string {
  mkdirSync(dataDir, { recursive: true });
  const filePath = resolveRelayDescriptorPath(dataDir);
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(descriptor, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  try {
    chmodSync(tmpPath, 0o600);
  } catch {
    // Windows ignores POSIX modes.
  }
  renameSync(tmpPath, filePath);
  return filePath;
}

export function readRelayDescriptor(dataDir: string): RelayDescriptor | null {
  const filePath = resolveRelayDescriptorPath(dataDir);
  if (!existsSync(filePath)) return null;
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed = relayDescriptorSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function removeRelayDescriptor(dataDir: string): void {
  const filePath = resolveRelayDescriptorPath(dataDir);
  try {
    rmSync(filePath, { force: true });
  } catch {
    // Already removed or inaccessible.
  }
}
