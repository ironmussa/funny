import { describe, expect, test } from 'bun:test';

import { findBareGitHubRefs, githubRefOfLink } from '@/lib/markdown-github-refs';

const numbers = (text: string) => findBareGitHubRefs(text).map((ref) => ref.number);

describe('findBareGitHubRefs', () => {
  test('finds references next to punctuation', () => {
    expect(numbers('PR #716, (#717) y #718/#719.')).toEqual([716, 717, 718, 719]);
  });

  test('leaves words, anchors, colors and decimals alone', () => {
    expect(numbers('a#12 &#39; ##12 #12px #12-x #12.5 #000 #1b1b1b')).toEqual([]);
  });

  test('a single digit counts only after a word that names an item', () => {
    expect(numbers('la opción #1')).toEqual([]);
    expect(numbers('issues #1 y #2')).toEqual([1, 2]);
  });
});

describe('githubRefOfLink', () => {
  const url = 'https://github.com/Acme/App/pull/716';

  test('takes a link whose text only names the item', () => {
    for (const text of ['#716', 'PR #716', 'acme/app#716', url]) {
      expect(githubRefOfLink(url, text)).toEqual({ number: 716, repo: 'acme/app' });
    }
  });

  test('keeps a link with its own text, or to a part of the item', () => {
    expect(githubRefOfLink(url, 'the composer fix')).toBeNull();
    expect(githubRefOfLink(`${url}#issuecomment-1`, '#716')).toBeNull();
    expect(githubRefOfLink('https://example.com/pull/716', '#716')).toBeNull();
  });
});
