/**
 * The `funny-artifact` command (openspec form-artifacts), through the real
 * script: it posts the questionnaire file to the loopback route with the
 * thread's token, the route asks the server for that thread, and the command
 * prints the link or writes the answers to files.
 */

import { afterAll, describe, expect, test, vi, mock } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  formLinkOrigin,
  grantArtifactCommand,
  revokeArtifactCommand,
} from '../../services/agent-artifact-command.js';
import { stopAgentMcpHttp } from '../../services/agent-mcp-http.js';
import { OLD_SERVER_REFUSAL } from '../../services/agent-startup/secret-requests-support.js';
import { canUseArtifactCommand } from '../../services/thread-context.js';

afterAll(() => stopAgentMcpHttp());

const dir = mkdtempSync(join(tmpdir(), 'funny-artifact-'));

/** Not `spawnSync`: the route under test is served by this process. */
async function run(env: Record<string, string>, args: string[], input?: string) {
  const child = Bun.spawn([env.FUNNY_ARTIFACT ?? '', ...args], {
    cwd: dir,
    env: { ...process.env, ...env },
    stdin: input === undefined ? 'ignore' : new Blob([input]),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { status, stdout, stderr };
}

describe('funny-artifact', () => {
  test("form: posts the file for the token's thread and prints the link once", async () => {
    const request = vi.fn(async () => ({
      id: 'art-1',
      title: 'Discovery',
      questionCount: 2,
      path: '/f/tok',
      origin: 'https://funny.example',
    }));
    const env = await grantArtifactCommand({ threadId: 't1', userId: 'u1' }, request);
    writeFileSync(join(dir, 'q.md'), '# Discovery\n\n## Goals\n\n### What?\n\n### Why?\n');

    const done = await run(env, ['form', 'q.md', '--label', 'Ada']);

    expect(done.stderr).toBe('');
    expect(done.status).toBe(0);
    expect(done.stdout).toContain('Link (shown once): https://funny.example/f/tok');
    expect(done.stdout).toContain('Artifact id: art-1');
    expect(request).toHaveBeenCalledWith('data:create_form_artifact', {
      threadId: 't1',
      markdown: '# Discovery\n\n## Goals\n\n### What?\n\n### Why?\n',
      linkLabel: 'Ada',
    });
  });

  test('answers: writes one file per link and prints paths and counts, not the answers', async () => {
    const request = vi.fn(async () => ({
      title: 'Discovery',
      questionCount: 2,
      links: [
        {
          linkId: 'l1',
          label: 'Ada',
          answered: 1,
          submitted: true,
          revoked: false,
          markdown: '# Discovery\n\n> the secret answer\n',
        },
      ],
    }));
    const env = await grantArtifactCommand({ threadId: 't1', userId: 'u1' }, request);

    const done = await run(env, ['answers', 'art-1', '--out', 'out']);

    expect(done.status).toBe(0);
    expect(done.stdout).toContain('Ada: 1/2 answered, submitted');
    expect(done.stdout).not.toContain('the secret answer');
    expect(readFileSync(join(dir, 'out', 'answers-discovery-1-ada.md'), 'utf8')).toContain(
      'the secret answer',
    );
    expect(request).toHaveBeenCalledWith('data:get_artifact_answers', {
      threadId: 't1',
      artifactId: 'art-1',
    });
  });

  test("the server's refusal is the command's error", async () => {
    const request = vi.fn(async () => ({ error: 'invalid', message: 'No questions found.' }));
    const env = await grantArtifactCommand({ threadId: 't1', userId: 'u1' }, request);
    const done = await run(env, ['form', 'q.md']);
    expect(done.status).toBe(1);
    expect(done.stderr).toContain('No questions found.');
  });

  test('a server from before artifacts is named as such', async () => {
    const request = vi.fn(async () => {
      throw new Error(OLD_SERVER_REFUSAL);
    });
    const env = await grantArtifactCommand({ threadId: 't1', userId: 'u1' }, request);
    const done = await run(env, ['form', 'q.md']);
    expect(done.status).toBe(1);
    expect(done.stderr).toContain('does not serve artifacts yet');
  });

  test('a revoked or unknown token reaches nothing', async () => {
    const request = vi.fn(async () => ({}));
    const env = await grantArtifactCommand({ threadId: 't2', userId: 'u1' }, request);
    revokeArtifactCommand('t2');
    const done = await run(env, ['form', 'q.md']);
    expect(done.status).toBe(1);
    expect(done.stderr).toContain('not available in this thread');
    expect(request).not.toHaveBeenCalled();
  });

  test('each thread has its own token, stable across starts', async () => {
    const first = await grantArtifactCommand({ threadId: 'a', userId: 'u1' });
    const again = await grantArtifactCommand({ threadId: 'a', userId: 'u1' });
    const other = await grantArtifactCommand({ threadId: 'b', userId: 'u1' });
    expect(again.FUNNY_AGENT_API_TOKEN).toBe(first.FUNNY_AGENT_API_TOKEN);
    expect(other.FUNNY_AGENT_API_TOKEN).not.toBe(first.FUNNY_AGENT_API_TOKEN);
  });
});

describe('funny-artifact board (board-artifacts)', () => {
  const board = (version: number) => ({
    id: 'b1',
    title: 'Checkout',
    version,
    document: [{ id: 'diagram-x1', type: 'flow_diagram', title: 'F', nodes: [], edges: [] }],
  });

  test('create: posts the title and the blocks file, prints the board and its block ids', async () => {
    const request = vi.fn(async () => ({ board: board(1) }));
    const env = await grantArtifactCommand({ threadId: 't1', userId: 'u1' }, request);
    writeFileSync(join(dir, 'blocks.json'), '[{"type":"divider"}]');

    const done = await run(env, ['board', 'create', '--title', 'Checkout', 'blocks.json']);

    expect(done.stderr).toBe('');
    expect(done.stdout).toContain('Board created: Checkout');
    expect(done.stdout).toContain('Board id: b1');
    expect(done.stdout).toContain('- diagram-x1 (flow_diagram)');
    expect(request).toHaveBeenCalledWith('data:create_board_artifact', {
      threadId: 't1',
      title: 'Checkout',
      documentJson: '[{"type":"divider"}]',
    });
  });

  test('edit: reads the edit from standard input and prints the ids it wrote', async () => {
    const request = vi.fn(async () => ({
      board: board(2),
      targetId: 'node-a1',
      childIds: ['edge-b2'],
    }));
    const env = await grantArtifactCommand({ threadId: 't1', userId: 'u1' }, request);
    const edit = '{"type":"insert","parentId":"diagram-x1","content":{"type":"flow_node"}}';

    const done = await run(env, ['board', 'edit', 'b1', '-'], edit);

    expect(done.status).toBe(0);
    expect(done.stdout).toContain('Version: 2');
    expect(done.stdout).toContain('Target: node-a1');
    expect(done.stdout).toContain('Also written: edge-b2');
    expect(request).toHaveBeenCalledWith('data:edit_board_artifact', {
      threadId: 't1',
      artifactId: 'b1',
      editJson: edit,
    });
  });

  test('show: writes the document to a file and prints its path, not the document', async () => {
    const request = vi.fn(async () => ({ board: board(3) }));
    const env = await grantArtifactCommand({ threadId: 't1', userId: 'u1' }, request);

    const done = await run(env, ['board', 'show', 'b1', '--out', 'boards']);

    expect(done.status).toBe(0);
    expect(done.stdout).toContain('Checkout (version 3)');
    expect(done.stdout).not.toContain('diagram-x1');
    expect(readFileSync(join(dir, 'boards', 'board-b1.json'), 'utf8')).toContain('diagram-x1');
    expect(request).toHaveBeenCalledWith('data:get_board_artifact', {
      threadId: 't1',
      artifactId: 'b1',
    });
  });

  test("a refused edit prints the server's reason and fails", async () => {
    const request = vi.fn(async () => ({
      error: 'invalid',
      message: 'content: "code_peek" blocks are not available on funny boards',
    }));
    const env = await grantArtifactCommand({ threadId: 't1', userId: 'u1' }, request);
    const done = await run(env, ['board', 'edit', 'b1', '-'], '{"type":"insert"}');
    expect(done.status).toBe(1);
    expect(done.stderr).toContain('"code_peek" blocks are not available');
  });

  test('a file outside the working directory is refused before anything is sent', async () => {
    const request = vi.fn(async () => ({ board: board(1) }));
    const env = await grantArtifactCommand({ threadId: 't1', userId: 'u1' }, request);
    const done = await run(env, ['board', 'create', '--title', 'X', '../../etc/passwd']);
    expect(done.status).toBe(1);
    expect(done.stderr).toContain('outside the working directory');
    expect(request).not.toHaveBeenCalled();
  });
});

describe('formLinkOrigin', () => {
  test("the server's public address wins, then the runner's", () => {
    const env = { FUNNY_PUBLIC_URL: 'https://pub.example/x', TEAM_SERVER_URL: 'http://srv:3001' };
    expect(formLinkOrigin('https://a.example', env)).toBe('https://a.example');
    expect(formLinkOrigin(undefined, env)).toBe('https://pub.example');
    expect(formLinkOrigin(undefined, { TEAM_SERVER_URL: 'http://srv:3001/' })).toBe(
      'http://srv:3001',
    );
    expect(formLinkOrigin('nope', {})).toBeNull();
  });
});

describe('canUseArtifactCommand', () => {
  test('never a read-only thread, a sandbox or an unknown thread', () => {
    expect(canUseArtifactCommand({})).toBe(true);
    expect(canUseArtifactCommand({ readOnly: 1 })).toBe(false);
    expect(canUseArtifactCommand({ runtime: 'sandbox' })).toBe(false);
    expect(canUseArtifactCommand(undefined)).toBe(false);
  });
});
