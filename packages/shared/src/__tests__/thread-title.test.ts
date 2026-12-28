import { describe, test, expect } from 'bun:test';

import {
  cleanThreadTitle,
  editableThreadTitle,
  parseGitHubPullRequestReference,
  parseLeadingPromptCommand,
  parseLeadingSlashCommand,
  parseLinearIssueReference,
  parseThreadTitleParts,
  parseThreadTitleForDisplay,
  renamedThreadTitle,
  threadDisplayTitle,
} from '../thread-title.js';

describe('cleanThreadTitle', () => {
  test('strips a leading <referenced-files> block', () => {
    const title =
      '<referenced-files>\n<file path="price_shoes_contactos_operaciones.csv">\nNombre,Cargo\nA,B\n</file>\n</referenced-files>\n\nque hay en este archivo';
    const { displayTitle, attachedFiles } = cleanThreadTitle(title);
    expect(displayTitle).toBe('que hay en este archivo');
    expect(attachedFiles.map((f) => f.path)).toEqual(['price_shoes_contactos_operaciones.csv']);
  });

  test('uses file names when the prompt text is empty', () => {
    const title =
      '<referenced-files>\n<file path="foo.txt">\nhello\n</file>\n<file path="bar/baz.csv">\nx\n</file>\n</referenced-files>';
    const { displayTitle, attachedFiles } = cleanThreadTitle(title);
    expect(displayTitle).toBe('foo.txt, baz.csv');
    expect(attachedFiles).toHaveLength(2);
  });

  test('sanitizes a truncated XML block so raw tags are never shown', () => {
    const title =
      '<referenced-files>\n<file path="price_shoes_contactos_operaciones.csv">\nNombre,Cargo\nA,B';
    const { displayTitle } = cleanThreadTitle(title);
    expect(displayTitle).not.toContain('<referenced-files>');
    expect(displayTitle).not.toContain('<file');
    expect(displayTitle).toContain('Nombre');
  });

  test('returns the title unchanged when no block is present', () => {
    const { displayTitle, attachedFiles } = cleanThreadTitle('Hello world');
    expect(displayTitle).toBe('Hello world');
    expect(attachedFiles).toEqual([]);
  });
});

describe('parseLeadingSlashCommand', () => {
  test('extracts a command that is the entire title', () => {
    expect(parseLeadingSlashCommand('/security-audit')).toEqual({
      command: 'security-audit',
      rest: '',
    });
  });

  test('extracts a command and the trailing text', () => {
    expect(parseLeadingSlashCommand('/security-audit check the auth layer')).toEqual({
      command: 'security-audit',
      rest: 'check the auth layer',
    });
  });

  test('supports namespaced commands', () => {
    expect(parseLeadingSlashCommand('/skill-creator:skill-creator make a thing')).toEqual({
      command: 'skill-creator:skill-creator',
      rest: 'make a thing',
    });
  });

  test('does not treat a file path as a command', () => {
    expect(parseLeadingSlashCommand('/home/user/file.ts is broken')).toEqual({
      command: null,
      rest: '/home/user/file.ts is broken',
    });
  });

  test('returns no command for plain prose', () => {
    expect(parseLeadingSlashCommand('fix the bug')).toEqual({
      command: null,
      rest: 'fix the bug',
    });
  });

  test('only matches a slash at the very start', () => {
    expect(parseLeadingSlashCommand('please run /security-audit')).toEqual({
      command: null,
      rest: 'please run /security-audit',
    });
  });
});

describe('parseLeadingPromptCommand', () => {
  test('extracts a leading slash command', () => {
    expect(parseLeadingPromptCommand('/security-audit check the auth layer')).toEqual({
      kind: 'slash',
      command: 'security-audit',
      rest: 'check the auth layer',
    });
  });

  test('extracts a leading exclamation command line', () => {
    expect(parseLeadingPromptCommand('! bun test --filter auth')).toEqual({
      kind: 'shell',
      command: 'bun test --filter auth',
      rest: '',
    });
  });

  test('supports exclamation commands without a separating space', () => {
    expect(parseLeadingPromptCommand('!npm run build')).toEqual({
      kind: 'shell',
      command: 'npm run build',
      rest: '',
    });
  });

  test('does not treat punctuation-only exclamation as a command', () => {
    expect(parseLeadingPromptCommand('!')).toEqual({
      kind: null,
      command: null,
      rest: '!',
    });
  });
});

describe('parseLinearIssueReference', () => {
  test('extracts a Linear issue URL and hides it from the display title', () => {
    expect(
      parseLinearIssueReference(
        'fix https://linear.app/goliiive-v3/issue/GOL-728/core-catalogo-publico-con today',
      ),
    ).toEqual({
      issueKey: 'GOL-728',
      url: 'https://linear.app/goliiive-v3/issue/GOL-728/core-catalogo-publico-con',
      displayTitle: 'fix today',
    });
  });

  test('trims trailing punctuation from the URL', () => {
    expect(
      parseLinearIssueReference('https://linear.app/goliiive-v3/issue/gol-773/example.'),
    ).toEqual({
      issueKey: 'GOL-773',
      url: 'https://linear.app/goliiive-v3/issue/gol-773/example',
      displayTitle: '',
    });
  });

  test('ignores non-Linear URLs', () => {
    expect(parseLinearIssueReference('https://example.com/goliiive-v3/issue/GOL-773/example')).toBe(
      null,
    );
  });
});

describe('parseGitHubPullRequestReference', () => {
  test('extracts a GitHub pull request URL and hides it from the display title', () => {
    expect(
      parseGitHubPullRequestReference(
        'revisar https://github.com/goliiive/goliiive-v2/pull/84 contra develop',
      ),
    ).toEqual({
      owner: 'goliiive',
      repo: 'goliiive-v2',
      prNumber: 84,
      url: 'https://github.com/goliiive/goliiive-v2/pull/84',
      displayTitle: 'revisar contra develop',
    });
  });

  test('trims trailing punctuation from the URL', () => {
    expect(parseGitHubPullRequestReference('https://github.com/o/r/pull/84/files.')).toEqual({
      owner: 'o',
      repo: 'r',
      prNumber: 84,
      url: 'https://github.com/o/r/pull/84/files',
      displayTitle: '',
    });
  });

  test('ignores non-PR GitHub URLs', () => {
    expect(
      parseGitHubPullRequestReference('https://github.com/goliiive/goliiive-v2/issues/84'),
    ).toBe(null);
  });
});

describe('parseThreadTitleParts', () => {
  test('keeps GitHub PR references in their original title position', () => {
    const parts = parseThreadTitleParts(
      'Puedes revisar este PR https://github.com/goliiive/goliiive-v2/pull/84 pero eta contra QA',
    );

    expect(
      parts.map((part) =>
        part.kind === 'text'
          ? { kind: part.kind, text: part.text }
          : { kind: part.kind, reference: part.reference },
      ),
    ).toEqual([
      { kind: 'text', text: 'Puedes revisar este PR' },
      {
        kind: 'githubPullRequest',
        reference: {
          owner: 'goliiive',
          repo: 'goliiive-v2',
          prNumber: 84,
          url: 'https://github.com/goliiive/goliiive-v2/pull/84',
          displayTitle: 'Puedes revisar este PR pero eta contra QA',
        },
      },
      { kind: 'text', text: 'pero eta contra QA' },
    ]);
    expect(parts.map((part) => part.id)).toEqual([
      'text:0:Puedes revisar este PR',
      'githubPullRequest:23:https://github.com/goliiive/goliiive-v2/pull/84',
      'text:70:pero eta contra QA',
    ]);
  });

  test('returns a stable single text part for titles without references', () => {
    expect(parseThreadTitleParts('fix a normal title')).toEqual([
      { id: 'text:0:fix a normal title', kind: 'text', text: 'fix a normal title' },
    ]);
  });
});

describe('parseThreadTitleForDisplay', () => {
  test('normalizes attachments, leading commands, and Linear issue references in one pass', () => {
    const parsed = parseThreadTitleForDisplay(
      '<referenced-files>\n<file path="src/a.ts" />\n</referenced-files>\n/fix-linear https://linear.app/goliiive-v3/issue/GOL-733/example revisar',
    );

    expect(parsed.attachedFiles.map((f) => f.path)).toEqual(['src/a.ts']);
    expect(parsed.leadingCommand).toEqual({
      kind: 'slash',
      command: 'fix-linear',
      rest: 'https://linear.app/goliiive-v3/issue/GOL-733/example revisar',
    });
    expect(parsed.linearIssue?.issueKey).toBe('GOL-733');
    expect(parsed.visibleText).toBe('revisar');
  });

  test('normalizes GitHub pull request references in one pass', () => {
    const parsed = parseThreadTitleForDisplay(
      '/review https://github.com/goliiive/goliiive-v2/pull/84 puedes revisar',
    );

    expect(parsed.leadingCommand).toEqual({
      kind: 'slash',
      command: 'review',
      rest: 'https://github.com/goliiive/goliiive-v2/pull/84 puedes revisar',
    });
    expect(parsed.githubPullRequest?.prNumber).toBe(84);
    expect(parsed.githubPullRequest?.url).toBe('https://github.com/goliiive/goliiive-v2/pull/84');
    expect(parsed.visibleText).toBe('puedes revisar');
  });

  test('exposes inline title parts for PR links without depending on assigned PR state', () => {
    const parsed = parseThreadTitleForDisplay(
      'Puedes revisar este PR https://github.com/goliiive/goliiive-v2/pull/84 pero eta contra QA',
    );

    expect(parsed.titleParts.map((part) => part.kind)).toEqual([
      'text',
      'githubPullRequest',
      'text',
    ]);
    expect(parsed.visibleText).toBe('Puedes revisar este PR pero eta contra QA');
  });
});

describe('threadDisplayTitle', () => {
  const attached = (body: string) =>
    `<referenced-files>\n<file path="src/lib/a.ts" />\n</referenced-files>${body}`;

  test('drops the attachment block and its mentions, and capitalizes', () => {
    expect(threadDisplayTitle(attached('\n\nfix @src/lib/a.ts please'))).toBe('Fix please');
  });

  test('shows the file names when the title is only attachments', () => {
    expect(threadDisplayTitle(attached(''))).toBe('A.ts');
  });

  test('joins a multi-line prompt into one line', () => {
    expect(threadDisplayTitle('un hilo\nno puedo\n\n es deci')).toBe('Un hilo no puedo es deci');
  });

  test('names Linear issues and pull requests by their number', () => {
    expect(
      threadDisplayTitle(
        'fix https://linear.app/acme/issue/GOL-773/some-slug as in https://github.com/a/b/pull/84',
      ),
    ).toBe('Fix GOL-773 as in #84');
  });

  test('keeps a leading URL or command as written', () => {
    expect(threadDisplayTitle('https://example.com/x review')).toBe('https://example.com/x review');
    expect(threadDisplayTitle('/security-audit check it')).toBe('/security-audit check it');
  });

  test('falls back when there is no title', () => {
    expect(threadDisplayTitle(undefined, 'Thread')).toBe('Thread');
    expect(threadDisplayTitle(null)).toBe('');
    expect(threadDisplayTitle('  \n ', 'Untitled')).toBe('Untitled');
  });
});

describe('renaming a title with attachments', () => {
  const title = '<referenced-files>\n<file path="a.csv" />\n</referenced-files>\n\nread this';

  test('edits the text only and keeps the attachments', () => {
    expect(editableThreadTitle(title)).toBe('read this');
    expect(renamedThreadTitle(title, 'sum this ')).toBe(title.replace('read this', 'sum this'));
  });

  test('is no rename when the text is unchanged or empty', () => {
    expect(renamedThreadTitle(title, 'read this')).toBeNull();
    expect(renamedThreadTitle(title, '  ')).toBeNull();
  });
});
