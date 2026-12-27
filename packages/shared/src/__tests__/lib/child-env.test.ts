/**
 * Security M8 — child processes (agents, PTYs, commands, git hooks) must not
 * inherit funny's infrastructure secrets.
 */
import { describe, test, expect } from 'bun:test';

import {
  SENSITIVE_ENV_VARS,
  buildChildEnv,
  isSensitiveEnvVar,
  scrubSensitiveEnv,
} from '../../lib/child-env.js';

const PARENT = {
  PATH: '/usr/bin',
  HOME: '/home/u',
  ANTHROPIC_API_KEY: 'sk-user-provider-key',
  GH_TOKEN: 'ghp_user',
  RUNNER_AUTH_SECRET: 'root-secret',
  RUNNER_INVITE_TOKEN: 'invite',
  FUNNY_RUNNER_FORWARDING_KEY: 'k_r',
  SCHEDULER_AUTH_SECRET: 'sched',
  INGEST_WEBHOOK_SECRET: 'ingest',
  DATABASE_URL: 'postgres://u:p@db/funny',
  BETTER_AUTH_SECRET: 'better',
  FUNNY_DESKTOP_RELAY: 'http://127.0.0.1:45123/secret-token',
  FUNNY_DESKTOP_INSTANCE: 'desktop-inst-1',
};

describe('child env scrubbing', () => {
  test('buildChildEnv drops every sensitive var from the parent env', () => {
    const env = buildChildEnv({ FORCE_COLOR: '1' }, PARENT);
    for (const name of [
      'RUNNER_AUTH_SECRET',
      'RUNNER_INVITE_TOKEN',
      'FUNNY_RUNNER_FORWARDING_KEY',
      'SCHEDULER_AUTH_SECRET',
      'INGEST_WEBHOOK_SECRET',
      'DATABASE_URL',
      'BETTER_AUTH_SECRET',
      'FUNNY_DESKTOP_RELAY',
      'FUNNY_DESKTOP_INSTANCE',
    ]) {
      expect(env[name]).toBeUndefined();
    }
    expect(env.FORCE_COLOR).toBe('1');
  });

  test('keeps ordinary vars and user-provider credentials agents need', () => {
    const env = scrubSensitiveEnv(PARENT);
    expect(env.PATH).toBe('/usr/bin');
    expect(env.HOME).toBe('/home/u');
    expect(env.ANTHROPIC_API_KEY).toBe('sk-user-provider-key');
    expect(env.GH_TOKEN).toBe('ghp_user');
  });

  test("a child does not get the runner's data directory, unless it is given on purpose", () => {
    const parent = { ...PARENT, FUNNY_DATA_DIR: '/data' };
    expect(buildChildEnv({}, parent).FUNNY_DATA_DIR).toBeUndefined();
    expect(buildChildEnv({ FUNNY_DATA_DIR: '/data' }, parent).FUNNY_DATA_DIR).toBe('/data');
  });

  test("a deployed runner's NODE_ENV=production does not reach a child, unless given on purpose", () => {
    const parent = { ...PARENT, NODE_ENV: 'production' };
    expect(buildChildEnv({}, parent).NODE_ENV).toBeUndefined();
    expect(buildChildEnv({ NODE_ENV: 'production' }, parent).NODE_ENV).toBe('production');
    expect(buildChildEnv({}, { ...PARENT, NODE_ENV: 'test' }).NODE_ENV).toBe('test');
  });

  test("funny's own ports do not reach a child, unless one is given on purpose", () => {
    // Regression: a game's Vite read funny's PORT and failed on the taken port.
    const parent = {
      ...PARENT,
      PORT: '5002',
      HOST: '0.0.0.0',
      VITE_PORT: '5173',
      RUNNER_PORT: '1',
    };
    const env = buildChildEnv({}, parent);
    for (const name of ['PORT', 'HOST', 'VITE_PORT', 'RUNNER_PORT']) {
      expect(env[name]).toBeUndefined();
    }
    expect(buildChildEnv({ PORT: '4174' }, parent).PORT).toBe('4174');
  });

  test('defaults to scrubbing the real process.env', () => {
    const prev = process.env.RUNNER_AUTH_SECRET;
    process.env.RUNNER_AUTH_SECRET = 'leak-me';
    try {
      expect(buildChildEnv().RUNNER_AUTH_SECRET).toBeUndefined();
    } finally {
      if (prev === undefined) delete process.env.RUNNER_AUTH_SECRET;
      else process.env.RUNNER_AUTH_SECRET = prev;
    }
  });

  test('matching is case-insensitive and the list covers the runner secrets', () => {
    expect(isSensitiveEnvVar('runner_auth_secret')).toBe(true);
    expect(SENSITIVE_ENV_VARS).toContain('RUNNER_AUTH_SECRET');
    expect(SENSITIVE_ENV_VARS).toContain('DATABASE_URL');
  });
});
