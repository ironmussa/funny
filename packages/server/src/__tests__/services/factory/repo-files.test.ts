/** A folder at a commit, and a new file offered as a pull request, over a fake GitHub REST. */
import { describe, expect, test } from 'bun:test';

import { createRepoGithub } from '@funny/core/github-app';
import { okAsync } from 'neverthrow';

import { createRepoFiles } from '../../../services/factory/github/repo-files.js';
import { fakeFetch } from '../../helpers/builders-services.js';

function filesOver(routes: Record<string, { status?: number; body?: unknown }>) {
  const calls: Array<{ call: string; body?: unknown }> = [];
  const fetchImpl = fakeFetch(async (url, init) => {
    const call = `${init?.method ?? 'GET'} ${url.replace('https://api.github.com', '')}`;
    calls.push({ call, ...(init?.body && { body: JSON.parse(String(init.body)) }) });
    const { status = 200, body = {} } = routes[call] ?? { status: 404 };
    return new Response(status === 204 ? null : JSON.stringify(body), { status });
  });
  const github = createRepoGithub({ tokenFor: () => okAsync('tok'), fetch: fetchImpl });
  return { files: createRepoFiles('o/r', github), calls };
}

const file = {
  branch: 'funny/automation-dead-code-abc',
  path: '.funny/automations/dead-code.yaml',
  content: 'id: dead-code\n',
  title: 'Save it',
  body: 'text',
};
const routes = {
  'GET /repos/o/r': { body: { default_branch: 'main' } },
  'GET /repos/o/r/commits/main': { body: { sha: 'abc' } },
  'POST /repos/o/r/git/refs': { status: 201 },
  'PUT /repos/o/r/contents/.funny/automations/dead-code.yaml': { status: 201 },
  'POST /repos/o/r/pulls': { status: 201, body: { number: 4, html_url: 'u/4' } },
  'DELETE /repos/o/r/git/refs/heads/funny/automation-dead-code-abc': { status: 204 },
};

describe('repository files', () => {
  test("a folder's entries come with git's ids and what they are", async () => {
    const { files } = filesOver({
      'GET /repos/o/r/contents/.funny/automations?ref=abc': {
        body: [
          { name: 'a.yaml', type: 'file', sha: 's1', size: 12 },
          { name: 'old', type: 'dir', sha: 's2', size: 0 },
          { name: 'l.yaml', type: 'symlink', sha: 's3', size: 3 },
          { name: 'm', type: 'submodule', sha: 's4', size: 0 },
        ],
      },
    });
    expect((await files.listFolderAt('.funny/automations', 'abc'))._unsafeUnwrap()).toEqual([
      { name: 'a.yaml', type: 'file', oid: 's1', size: 12 },
      { name: 'old', type: 'dir', oid: 's2', size: 0 },
      { name: 'l.yaml', type: 'symlink', oid: 's3', size: 3 },
      { name: 'm', type: 'other', oid: 's4', size: 0 },
    ]);
  });

  test('an absent folder, and a path that is a file, are null', async () => {
    const { files } = filesOver({
      'GET /repos/o/r/contents/README.md?ref=abc': {
        body: { name: 'README.md', type: 'file', sha: 's' },
      },
    });
    expect((await files.listFolderAt('.funny/automations', 'abc'))._unsafeUnwrap()).toBeNull();
    expect((await files.listFolderAt('README.md', 'abc'))._unsafeUnwrap()).toBeNull();
  });

  test('a file is offered from the default branch, never replacing one', async () => {
    const { files, calls } = filesOver(routes);
    expect((await files.proposeFile(file))._unsafeUnwrap()).toEqual({ number: 4, url: 'u/4' });
    expect(calls.slice(2)).toEqual([
      { call: 'POST /repos/o/r/git/refs', body: { ref: `refs/heads/${file.branch}`, sha: 'abc' } },
      {
        call: `PUT /repos/o/r/contents/${file.path}`,
        body: {
          message: file.title,
          content: Buffer.from(file.content).toString('base64'),
          branch: file.branch,
        },
      },
      {
        call: 'POST /repos/o/r/pulls',
        body: { head: file.branch, base: 'main', title: file.title, body: file.body },
      },
    ]);
  });

  test('a refused file leaves no branch behind', async () => {
    const { files, calls } = filesOver({
      ...routes,
      'PUT /repos/o/r/contents/.funny/automations/dead-code.yaml': { status: 422 },
    });
    expect((await files.proposeFile(file))._unsafeUnwrapErr().status).toBe(422);
    expect(calls.at(-1)?.call).toBe(`DELETE /repos/o/r/git/refs/heads/${file.branch}`);
  });
});
