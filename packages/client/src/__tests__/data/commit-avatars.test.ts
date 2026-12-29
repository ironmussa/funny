/**
 * GitHub avatars of the commit graph: a page covers every commit it names, so a
 * commit without an avatar is not asked about on its own (the cascade of one
 * request per such commit), and what a project learned is reused by the next
 * git context instead of being read again.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test, vi } from 'bun:test';

import { errAsync, okAsync } from 'neverthrow';

import { ensureCommitAvatars } from '@/data/commit-avatars/loaders';
import { getCommitAvatarsStore } from '@/data/commit-avatars/store';
import type { DataLayer } from '@/data/data-layer';
import { githubApi } from '@/lib/api/github';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

let layer: DataLayer;
let api: { githubCommitAuthors: ReturnType<typeof vi.fn> };
beforeEach(() => {
  layer = installTestDataLayer();
  // SAFETY: each test gives the spy the answers it reads; the loader only awaits them.
  api = { githubCommitAuthors: spyOn(githubApi, 'githubCommitAuthors') as never };
});
afterEach(() => {
  api.githubCommitAuthors.mockRestore();
  resetTestDataLayer();
});

const author = (sha: string) => ({ sha, login: 'octocat', avatar_url: `https://avatars/${sha}` });
const anchors = () => api.githubCommitAuthors.mock.calls.map((call) => call[1].sha);
const avatars = () => getCommitAvatarsStore(layer).avatarsOf('p1');

describe('commit avatars', () => {
  test('a commit without an avatar that a page named is not asked about', async () => {
    // b and d have no GitHub account: the page names them without an author.
    api.githubCommitAuthors.mockReturnValueOnce(
      okAsync({ authors: [author('a'), author('c')], shas: ['a', 'b', 'c', 'd'] }),
    );
    await ensureCommitAvatars('p1', ['a', 'b', 'c', 'd'], {}, layer);

    expect(anchors()).toEqual(['a']);
    expect([...avatars().keys()]).toEqual(['a', 'c']);
  });

  test('the next page is anchored at the first commit no page named', async () => {
    api.githubCommitAuthors
      .mockReturnValueOnce(okAsync({ authors: [author('a')], shas: ['a', 'b'] }))
      .mockReturnValueOnce(okAsync({ authors: [author('c')], shas: ['c', 'd'] }));
    await ensureCommitAvatars('p1', ['a', 'b', 'c', 'd'], {}, layer);

    expect(anchors()).toEqual(['a', 'c']);
  });

  test('another git context of the project reads nothing again', async () => {
    api.githubCommitAuthors.mockReturnValueOnce(
      okAsync({ authors: [author('a')], shas: ['a', 'b'] }),
    );
    await ensureCommitAvatars('p1', ['a', 'b'], {}, layer);
    const first = avatars();

    await ensureCommitAvatars('p1', ['b', 'a'], {}, layer);
    expect(api.githubCommitAuthors).toHaveBeenCalledTimes(1);
    expect(avatars()).toBe(first);
  });

  test('readers are told only when an avatar is new', async () => {
    const onChange = vi.fn();
    getCommitAvatarsStore(layer).subscribe(onChange);
    api.githubCommitAuthors
      .mockReturnValueOnce(okAsync({ authors: [author('a')], shas: ['a'] }))
      .mockReturnValueOnce(okAsync({ authors: [], shas: ['b'] }));
    await ensureCommitAvatars('p1', ['a', 'b'], {}, layer);

    expect(anchors()).toEqual(['a', 'b']);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  test('an unpushed commit is never an anchor', async () => {
    api.githubCommitAuthors.mockReturnValueOnce(okAsync({ authors: [author('b')], shas: ['b'] }));
    await ensureCommitAvatars('p1', ['local', 'b'], { skip: new Set(['local']) }, layer);

    expect(anchors()).toEqual(['b']);
  });

  test('a repository GitHub knows nothing about is left alone after three answers', async () => {
    let now = 1_000_000;
    const options = { now: () => now };
    api.githubCommitAuthors.mockReturnValue(okAsync({ authors: [], shas: [] }));
    const shas = ['a', 'b', 'c', 'd', 'e'];
    await ensureCommitAvatars('p1', shas, options, layer);
    expect(anchors()).toEqual(['a', 'b', 'c']);

    // The graph reloads: no more requests while the pause holds.
    await ensureCommitAvatars('p1', [...shas], options, layer);
    expect(api.githubCommitAuthors).toHaveBeenCalledTimes(3);

    // Later the commits may have been pushed: they are asked about again.
    now += 5 * 60_000;
    api.githubCommitAuthors.mockReturnValue(
      okAsync({ authors: [author('a')], shas: ['a', 'b', 'c', 'd', 'e'] }),
    );
    await ensureCommitAvatars('p1', shas, options, layer);
    expect(anchors().at(-1)).toBe('a');
    expect(avatars().get('a')).toBe('https://avatars/a');
  });

  test('a failed read covers nothing and the next call asks again', async () => {
    api.githubCommitAuthors.mockReturnValueOnce(errAsync({ type: 'INTERNAL', message: 'down' }));
    await ensureCommitAvatars('p1', ['a'], {}, layer);
    api.githubCommitAuthors.mockReturnValueOnce(okAsync({ authors: [author('a')], shas: ['a'] }));
    await ensureCommitAvatars('p1', ['a'], {}, layer);

    expect(anchors()).toEqual(['a', 'a']);
    expect(avatars().get('a')).toBe('https://avatars/a');
  });

  test('a call during a walk runs after it, with the latest commits', async () => {
    let answer: (value: unknown) => void = () => undefined;
    api.githubCommitAuthors.mockReturnValueOnce(
      // SAFETY: the loader only awaits the result; a thenable stands in for ResultAsync.
      new Promise((resolve) => {
        answer = resolve;
      }) as never,
    );
    const first = ensureCommitAvatars('p1', ['a'], {}, layer);
    const second = ensureCommitAvatars('p1', ['a', 'z'], {}, layer);
    api.githubCommitAuthors.mockReturnValueOnce(okAsync({ authors: [author('z')], shas: ['z'] }));
    answer(await okAsync({ authors: [author('a')], shas: ['a'] }));
    await Promise.all([first, second]);

    expect(anchors()).toEqual(['a', 'z']);
    expect([...avatars().keys()]).toEqual(['a', 'z']);
  });

  // Regression: the walk that ran a queued call kept the skip list of the call
  // before it, so commits pushed nowhere were asked about again and again.
  test('a call during a walk keeps its own unpushed commits out', async () => {
    let answer: (value: unknown) => void = () => undefined;
    api.githubCommitAuthors.mockReturnValueOnce(
      // SAFETY: the loader only awaits the result; a thenable stands in for ResultAsync.
      new Promise((resolve) => {
        answer = resolve;
      }) as never,
    );
    const first = ensureCommitAvatars('p1', ['a'], {}, layer);
    const second = ensureCommitAvatars('p1', ['local', 'z'], { skip: new Set(['local']) }, layer);
    api.githubCommitAuthors.mockReturnValue(okAsync({ authors: [author('z')], shas: ['z'] }));
    answer(await okAsync({ authors: [author('a')], shas: ['a'] }));
    await Promise.all([first, second]);

    expect(anchors()).toEqual(['a', 'z']);
  });

  test('an older runner that names only authored commits still stops', async () => {
    // No `shas`: only the anchor and the authored commits are covered.
    api.githubCommitAuthors.mockReturnValue(okAsync({ authors: [author('a')] }));
    const shas = Array.from({ length: 30 }, (_, i) => `s${i}`);
    await ensureCommitAvatars('p1', ['a', ...shas], {}, layer);

    expect(api.githubCommitAuthors.mock.calls.length).toBeLessThanOrEqual(8);
  });
});
