import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** What a bootstrap child left behind, read before its data directory is removed. */
interface BootstrapRun {
  dataDir: string;
  output: string;
  exitCode: number;
}

/**
 * Runs `body` in a child process over an empty migrated database, with the
 * installed Better Auth adapter rather than the route tests' authentication
 * mocks: the environment-driven singletons need a process of their own.
 * `body` sees `initBetterAuth`, `listUsers()` and `signIn(password)`.
 */
async function runBootstrap(
  body: string,
  env: Record<string, string>,
  check: (run: BootstrapRun) => void,
): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), 'funny-auth-bootstrap-'));
  try {
    const child = Bun.spawn(
      [
        process.execPath,
        '--no-env-file',
        '-e',
        `
          const { initDatabase, closeDatabase } = await import('./src/db/index.ts');
          const { autoMigrate } = await import('./src/db/migrate.ts');
          const { initBetterAuth, auth } = await import('./src/lib/auth.ts');
          const listUsers = async () => (await auth.$context).internalAdapter.listUsers(10, 0);
          const signIn = (password) =>
            auth.handler(new Request('http://localhost:3001/api/auth/sign-in/username', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:3001' },
              body: JSON.stringify({ username: 'bootstrapadmin', password }),
            }));
          const result = await initDatabase();
          if (result.isErr()) throw new Error(result.error);
          try {
            await autoMigrate();
            ${body}
          } finally {
            await closeDatabase();
          }
        `,
      ],
      {
        cwd: resolve(import.meta.dir, '../..'),
        env: {
          ...process.env,
          FUNNY_DATA_DIR: dataDir,
          DATABASE_URL: '',
          ADMIN_USERNAME: 'bootstrapadmin',
          ADMIN_EMAIL: 'bootstrap@example.com',
          BETTER_AUTH_SECRET: 'bootstrap-test-secret-with-at-least-32-characters',
          BETTER_AUTH_BASE_URL: 'http://localhost:3001',
          BETTER_AUTH_COOKIE_SECURE: 'false',
          CORS_ORIGINS: 'http://localhost:3001',
          ...env,
        },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    check({ dataDir, output: stdout + stderr, exitCode });
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}

test('the real auth adapter seeds one admin and supports login after restart', async () => {
  await runBootstrap(
    `
      await initBetterAuth();
      const first = await listUsers();
      if (first.length !== 1 || first[0].role !== 'admin') {
        throw new Error('Bootstrap did not create exactly one admin');
      }
      await initBetterAuth();
      const second = await listUsers();
      if (second.length !== 1 || second[0].id !== first[0].id) {
        throw new Error('Repeated initialization changed the admin account');
      }
      const response = await signIn(process.env.ADMIN_PASSWORD);
      if (response.status !== 200) throw new Error('Admin login failed: ' + response.status);
    `,
    { ADMIN_PASSWORD: 'Bootstrap-Test-Password-739!' },
    ({ exitCode, output }) => expect(exitCode, output).toBe(0),
  );
}, 20_000);

/** Issue #734: the refused value is a handled fallback, so it is a warning. */
test('a rejected ADMIN_PASSWORD is a warning and the admin gets a generated password', async () => {
  const rejected = 'rejected-bootstrap-value';
  await runBootstrap(
    `
      await initBetterAuth();
      const users = await listUsers();
      if (users.length !== 1 || users[0].role !== 'admin') {
        throw new Error('Bootstrap did not create exactly one admin');
      }
      const file = await Bun.file(process.env.FUNNY_DATA_DIR + '/admin-password.txt').text();
      const generated = await signIn(file.match(/^Password: (.+)$/m)[1]);
      if (generated.status !== 200) throw new Error('Generated login failed: ' + generated.status);
      const refused = await signIn(process.env.ADMIN_PASSWORD);
      if (refused.status === 200) throw new Error('The rejected password signs in');
    `,
    // The production console writes one JSON record per line; no telemetry export.
    { ADMIN_PASSWORD: rejected, NODE_ENV: 'production', LOG_LEVEL: 'info', OTLP_ENDPOINT: '' },
    ({ dataDir, exitCode, output }) => {
      expect(exitCode, output).toBe(0);

      const records = output
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line));
      const fallback = records.filter((record) =>
        record.message.startsWith('ADMIN_PASSWORD env did not meet password policy'),
      );
      expect(fallback).toHaveLength(1);
      expect(fallback[0]).toMatchObject({
        level: 'warn',
        message:
          'ADMIN_PASSWORD env did not meet password policy — falling back to a generated password',
        namespace: 'auth',
        reason: 'Password must contain uppercase, lowercase, and numeric characters',
      });
      expect(records.map((record) => record.action)).toContain('auth.weak_admin_password_rejected');

      const passwordPath = join(dataDir, 'admin-password.txt');
      expect(statSync(passwordPath).mode & 0o777).toBe(0o600);
      const generated = /^Password: (.+)$/m.exec(readFileSync(passwordPath, 'utf8'))?.[1];
      expect(generated).toBeString();
      expect(output).not.toContain(rejected);
      expect(output).not.toContain(String(generated));
    },
  );
}, 20_000);

/** The cookie names a sign-in sets, for a server that runs as `instance` ('' is the main funny). */
async function sessionCookieNames(instance: string): Promise<string[]> {
  const password = 'Correct-Horse-1';
  let names: string[] = [];
  await runBootstrap(
    `
      await initBetterAuth();
      const res = await signIn(${JSON.stringify(password)});
      const names = res.headers.getSetCookie().map((cookie) => cookie.split('=')[0]);
      console.log('COOKIES ' + JSON.stringify(names));
    `,
    { ADMIN_PASSWORD: password, FUNNY_INSTANCE: instance },
    ({ output, exitCode }) => {
      expect(exitCode).toBe(0);
      names = JSON.parse(/^COOKIES (.*)$/m.exec(output)?.[1] ?? '[]');
    },
  );
  return names;
}

// Browsers share the cookies of every port of localhost: with one name, signing
// in to an isolated instance ended the main funny's session, and the reverse.
test('an isolated instance signs in without replacing the main funny session cookie', async () => {
  const main = await sessionCookieNames('');
  const instance = await sessionCookieNames('review');

  expect(main).toContain('better-auth.session_token');
  expect(instance).toContain('funny-review.session_token');
  expect(instance.filter((name) => main.includes(name))).toEqual([]);
});
