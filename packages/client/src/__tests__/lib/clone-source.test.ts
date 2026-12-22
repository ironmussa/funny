import { describe, expect, test } from 'bun:test';

import { isCloneAccessError, parseCloneSource, repoSearchQuery } from '@/lib/clone-source';

const REACT = 'https://github.com/facebook/react.git';

describe('parseCloneSource', () => {
  test.each([
    ['facebook/react', REACT, 'facebook/react'],
    ['  facebook/react  ', REACT, 'facebook/react'],
    ['github.com/facebook/react', REACT, 'facebook/react'],
    ['https://github.com/facebook/react', REACT, 'facebook/react'],
    ['https://github.com/facebook/react/', REACT, 'facebook/react'],
    ['http://www.github.com/facebook/react.git', REACT, 'facebook/react'],
    ['https://github.com/facebook/react/tree/main/packages?x=1#readme', REACT, 'facebook/react'],
    ['git@github.com:facebook/react.git', REACT, 'facebook/react'],
    ['ssh://git@github.com:22/facebook/react.git', REACT, 'facebook/react'],
    ['https://user:secret@github.com/facebook/react', REACT, 'facebook/react'],
    [
      'https://gitlab.com/group/sub/app/-/tree/main',
      'https://gitlab.com/group/sub/app.git',
      'group/sub/app',
    ],
    ['git@gitlab.com:group/app.git', 'ssh://git@gitlab.com/group/app.git', 'group/app'],
    [
      'ssh://git@gitlab.com:443/group/app.git',
      'ssh://git@gitlab.com:443/group/app.git',
      'group/app',
    ],
    ['https://bitbucket.org/team/app/src/main', 'https://bitbucket.org/team/app.git', 'team/app'],
    [
      'https://org@dev.azure.com/org/My%20Project/_git/app',
      'https://dev.azure.com/org/My%20Project/_git/app',
      'org/My Project/app',
    ],
    [
      'git@ssh.dev.azure.com:v3/org/project/app',
      'ssh://git@ssh.dev.azure.com/v3/org/project/app',
      'org/project/app',
    ],
  ])('%s', (input, cloneUrl, fullName) => {
    expect(parseCloneSource(input)).toMatchObject({ cloneUrl, fullName });
  });

  test.each([
    '',
    'react',
    'my search text',
    'facebook/',
    'facebook/..',
    'a/b/c',
    'https://github.com/facebook',
    'https://example.com/facebook/react',
    'https://github.com.evil.test/facebook/react',
    'file:///etc/passwd',
  ])('names no repository: %j', (input) => {
    expect(parseCloneSource(input)).toBeNull();
  });
});

test('a pasted URL searches for its repository name, without credentials', () => {
  expect(repoSearchQuery('https://user:secret@github.com/facebook/react')).toBe('react');
  expect(repoSearchQuery('facebook/react')).toBe('facebook/react');
  expect(repoSearchQuery('some text')).toBe('some text');
});

test('tells a missing or closed repository from other clone failures', () => {
  expect(isCloneAccessError('remote: Repository not found.')).toBe(true);
  expect(
    isCloneAccessError(
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
    ),
  ).toBe(true);
  expect(isCloneAccessError('fatal: early EOF')).toBe(false);
  expect(
    isCloneAccessError("Cloning into '/home/me/access denied'...\nfatal: unable to connect"),
  ).toBe(false);
  expect(isCloneAccessError('fatal: could not create work tree: Permission denied')).toBe(false);
});
