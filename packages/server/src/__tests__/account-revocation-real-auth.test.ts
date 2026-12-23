import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * Security audit 2026-12-21, `server/runner-auth:ignores-owner-account-state`:
 * removing or banning an account ended its sessions but not its runner, whose
 * open stream and token kept working, nor its unused invite token. Runs the
 * installed Better Auth and the real gRPC endpoint.
 */
test('removing or banning an account ends its runners, invite tokens and memberships', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'funny-account-revocation-'));
  try {
    // A child process isolates the environment-driven singletons (DB, auth).
    const child = Bun.spawn(
      [
        process.execPath,
        '--no-env-file',
        '-e',
        `
          const { eq } = await import('drizzle-orm');
          const { initDatabase, closeDatabase, db } = await import('./src/db/index.ts');
          const { autoMigrate } = await import('./src/db/migrate.ts');
          const { initBetterAuth, auth } = await import('./src/lib/auth.ts');
          const schema = await import('./src/db/schema.ts');
          const rm = await import('./src/services/runner-manager.ts');
          const ps = await import('./src/services/profile-service.ts');
          const pm = await import('./src/services/project-manager.ts');
          const pat = await import('./src/services/personal-access-tokens.ts');
          const { connectionStore } = await import('./src/services/github-app/user-connection.ts');
          const { RunnerGrpcSessionRegistry } = await import('./src/services/grpc/session-registry.ts');
          const { startRunnerGrpcEndpoint } = await import('./src/services/grpc/runner-grpc-server.ts');
          const { resolveRunnerGrpcConfig } = await import('./src/services/grpc/config.ts');

          const check = (ok, msg) => { if (!ok) throw new Error(msg); };
          const result = await initDatabase();
          if (result.isErr()) throw new Error(result.error);
          let endpoint;
          try {
            await autoMigrate();
            await initBetterAuth();
            const signIn = await auth.api.signInUsername({
              body: { username: 'revokeadmin', password: process.env.ADMIN_PASSWORD },
              returnHeaders: true,
            });
            const headers = new Headers({
              cookie: signIn.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '),
            });
            const adminId = signIn.response.user.id;
            const now = new Date().toISOString();
            await db.insert(schema.projects).values({
              id: 'p1', name: 'p1', path: '/tmp/p1', userId: adminId, createdAt: now,
            });

            const sessions = new RunnerGrpcSessionRegistry({ heartbeatTimeoutMs: 60_000 });
            endpoint = await startRunnerGrpcEndpoint({
              config: { ...resolveRunnerGrpcConfig({}), enabled: true, host: '127.0.0.1', port: 0 },
              sessionRegistry: sessions,
            });

            const member = async (name) => {
              const { user } = await auth.api.createUser({
                headers,
                body: { name, email: name + '@example.com', password: 'Member-Test-Password-42', data: { username: name } },
              });
              await pm.addMember('p1', user.id, 'member');
              const runner = await rm.registerRunner({ name, hostname: name, os: 'linux' }, user.id);
              const ended = [];
              sessions.activate(runner.runnerId, { invalidate: (reason) => ended.push(reason) }, user.id);
              (await pat.createPersonalAccessToken(user.id, 'script'))._unsafeUnwrap();
              await connectionStore.connect(user.id, '42', { githubUserId: '1', login: name }, {
                accessToken: 'ghu_' + name, accessExpiresAt: null, refreshToken: null, refreshExpiresAt: null,
              });
              const invite = await ps.getOrCreateRunnerInviteToken(user.id);
              check((await rm.authenticateRunner(runner.token)) === runner.runnerId, name + ': runner refused before');
              return { id: user.id, runner, ended, invite };
            };
            const tokens = (id) =>
              db.select().from(schema.personalAccessTokens).where(eq(schema.personalAccessTokens.userId, id));
            const memberships = (id) =>
              db.select().from(schema.projectMembers).where(eq(schema.projectMembers.userId, id));
            const refused = async (who, label) => {
              check(who.ended.length === 1, label + ': the open session was not ended');
              check(!sessions.hasSession(who.runner.runnerId), label + ': the session is still active');
              check((await rm.authenticateRunner(who.runner.token)) === null, label + ': the bearer still works');
              check((await ps.validateRunnerInviteToken(who.invite)) === null, label + ': the invite token still works');
            };

            const bystander = await member('bystander');

            const removed = await member('removed');
            await auth.api.removeUser({ headers, body: { userId: removed.id } });
            await refused(removed, 'removed');
            check((await rm.getRunner(removed.runner.runnerId)) === null, 'removed: the runner row stays');
            check((await tokens(removed.id)).length === 0, 'removed: the API token stays');
            check((await memberships(removed.id)).length === 0, 'removed: the membership stays');
            check((await connectionStore.get(removed.id)) === null, 'removed: the GitHub connection stays');
            check((await connectionStore.get(bystander.id)) !== null, 'another account lost its GitHub connection');

            const banned = await member('banned');
            await auth.api.banUser({ headers, body: { userId: banned.id } });
            await refused(banned, 'banned');
            check((await tokens(banned.id)).length === 1, 'banned: the API token went');
            check((await memberships(banned.id)).length === 1, 'banned: the membership went');
            // A lifted ban gives the same runner its access back.
            await auth.api.unbanUser({ headers, body: { userId: banned.id } });
            check(
              (await rm.authenticateRunner(banned.runner.token)) === banned.runner.runnerId,
              'unbanned: the runner is still refused',
            );

            check(bystander.ended.length === 0, 'another account lost its session');
            check(
              (await rm.authenticateRunner(bystander.runner.token)) === bystander.runner.runnerId,
              'another account lost its runner',
            );
          } finally {
            await endpoint?.shutdown(100);
            await closeDatabase();
          }
          process.exit(0);
        `,
      ],
      {
        cwd: resolve(import.meta.dir, '../..'),
        env: {
          ...process.env,
          FUNNY_DATA_DIR: dataDir,
          DATABASE_URL: '',
          ADMIN_USERNAME: 'revokeadmin',
          ADMIN_EMAIL: 'revokeadmin@example.com',
          ADMIN_PASSWORD: 'Revoke-Admin-Password-739!',
          BETTER_AUTH_SECRET: 'revoke-test-secret-with-at-least-32-characters',
          BETTER_AUTH_BASE_URL: 'http://localhost:3001',
          BETTER_AUTH_COOKIE_SECURE: 'false',
          CORS_ORIGINS: 'http://localhost:3001',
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
    expect(exitCode, stdout + stderr).toBe(0);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 30_000);
