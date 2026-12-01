import { describe, expect, test } from 'bun:test';

import { reflowCommitBody } from '@/lib/commit-body';

describe('reflowCommitBody', () => {
  test('joins the hard wraps of a paragraph', () => {
    expect(reflowCommitBody('The prompt footer was\nthe small size.')).toBe(
      'The prompt footer was the small size.',
    );
  });

  test('keeps paragraphs, list items, indented lines and trailers apart', () => {
    const body = [
      'First line\ncontinues.',
      '',
      '- one\n  two',
      '- three',
      '',
      'Co-Authored-By: Someone <a@b.c>',
    ].join('\n');
    expect(reflowCommitBody(body)).toBe(
      [
        'First line continues.',
        '',
        '- one',
        '  two',
        '- three',
        '',
        'Co-Authored-By: Someone <a@b.c>',
      ].join('\n'),
    );
  });
});
