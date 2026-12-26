import { describe, expect, test } from 'bun:test';

import { claudeSpawnEnv } from '../agents/sdk-claude-helpers.js';

describe('claudeSpawnEnv', () => {
  // Regression: a project secret named like one of funny's infrastructure
  // secrets (RAILWAY_API_TOKEN, DATABASE_URL) was scrubbed at spawn, so the
  // agent saw an empty variable the secret card said was delivered.
  test('keeps a delivered variable whose name is an infrastructure secret', () => {
    const delivered = { RAILWAY_API_TOKEN: 'user-token', DATABASE_URL: 'postgres://project' };
    const env = claudeSpawnEnv({ PATH: '/usr/bin', ...delivered }, delivered);
    expect(env.RAILWAY_API_TOKEN).toBe('user-token');
    expect(env.DATABASE_URL).toBe('postgres://project');
    expect(env.PATH).toBe('/usr/bin');
  });

  test('the delivered value wins over one the SDK merged back from the runner', () => {
    const env = claudeSpawnEnv(
      { DATABASE_URL: 'postgres://runner' },
      { DATABASE_URL: 'postgres://project' },
    );
    expect(env.DATABASE_URL).toBe('postgres://project');
  });

  test('still drops infrastructure secrets that were not delivered', () => {
    const env = claudeSpawnEnv(
      { RUNNER_AUTH_SECRET: 'runner', RAILWAY_TOKEN: 'runner', HOME: '/home/u' },
      { RAILWAY_API_TOKEN: 'user-token' },
    );
    expect(env).toEqual({ HOME: '/home/u', RAILWAY_API_TOKEN: 'user-token' });
  });

  test("drops the runner's NODE_ENV=production, and keeps the project's own", () => {
    const sdkEnv = { NODE_ENV: 'production', HOME: '/home/u' };
    expect(claudeSpawnEnv(sdkEnv, {})).toEqual({ HOME: '/home/u' });
    expect(claudeSpawnEnv(sdkEnv, { NODE_ENV: 'production' })).toEqual(sdkEnv);
  });

  test('drops the nested-session markers, delivered or not', () => {
    const env = claudeSpawnEnv(
      { CLAUDECODE: '1', CLAUDE_CODE_ENTRY_POINT: 'cli', HOME: '/home/u' },
      { CLAUDECODE: '1' },
    );
    expect(env).toEqual({ HOME: '/home/u' });
  });

  test('without a delivered env it only scrubs', () => {
    expect(claudeSpawnEnv({ PGPASSWORD: 'x', LANG: 'C' }, undefined)).toEqual({ LANG: 'C' });
  });
});
