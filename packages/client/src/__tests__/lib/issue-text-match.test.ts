import { describe, expect, test } from 'bun:test';

import { issueMatchesText, issueTitleHighlights } from '@/lib/issue-text-match';

const issue = {
  number: 4,
  title: 'Gemini: support thinking/reasoning effort once exposed by gemini-cli ACP',
  labels: [{ name: 'on-hold', color: 'ededed' }],
  user: { login: 'argenisleon', avatar_url: '' },
};

describe('issueMatchesText', () => {
  test('matches part of a word of the title, whatever the case', () => {
    expect(issueMatchesText(issue, 'gemi')).toBe(true);
    expect(issueMatchesText(issue, 'REASON')).toBe(true);
  });

  test('every word must appear, in any order and place', () => {
    expect(issueMatchesText(issue, 'acp gemini')).toBe(true);
    expect(issueMatchesText(issue, 'gemini cursor')).toBe(false);
  });

  test('matches the number, with or without #, the labels and the author', () => {
    expect(issueMatchesText(issue, '#4')).toBe(true);
    expect(issueMatchesText(issue, '4')).toBe(true);
    expect(issueMatchesText(issue, 'hold')).toBe(true);
    expect(issueMatchesText(issue, 'argenis')).toBe(true);
  });

  test('an empty search matches every issue', () => {
    expect(issueMatchesText(issue, '   ')).toBe(true);
    expect(issueMatchesText({ ...issue, user: null }, '')).toBe(true);
  });
});

describe('issueTitleHighlights', () => {
  const marked = (title: string, text: string) =>
    issueTitleHighlights(title, text).map((r) => title.slice(r.start, r.end));

  test('marks every word, wherever it is in the title', () => {
    expect(marked(issue.title, 'acp gemi')).toEqual(['Gemi', 'gemi', 'ACP']);
  });

  test('joins overlapping words and marks nothing without a search', () => {
    expect(marked('Gemini thinking', 'gemi emin')).toEqual(['Gemin']);
    expect(marked('Gemini thinking', '  ')).toEqual([]);
    expect(marked('Gemini thinking', 'cursor')).toEqual([]);
  });
});
