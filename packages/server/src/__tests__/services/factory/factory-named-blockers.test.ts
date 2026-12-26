/**
 * Which issues the `## Blocked by` section of an issue's text names (issue
 * #798). Text only: whether each is open or linked is read elsewhere.
 */
import { describe, expect, test } from 'bun:test';

import {
  MAX_NAMED_BLOCKERS,
  namedBlockers,
} from '../../../services/factory/admission/factory-named-blockers.js';

const url = 'https://github.com/o/r/issues/1';
const named = (body: string) => namedBlockers({ repo: 'o/r', number: 1, url, body });

describe('namedBlockers', () => {
  test('names the issues of the section, each once, in order', () => {
    expect(named('## Blocked by\n\n- #12 the parser\n- [ ] #7, (#12)\n')).toEqual([12, 7]);
  });

  test.each([
    ['no section', 'Blocked by #5'],
    ['no text', ''],
    ['another heading', '## Blocked by design\n#5'],
    ['a deeper heading', '### Blocked by\n#5'],
    ['the issue itself', '## Blocked by\n#1'],
    ['a word that only looks like a reference', '## Blocked by\nabc#5 &#5; x/#5 #5a #0'],
  ])('names nothing for %s', (_case, body) => {
    expect(named(body)).toEqual([]);
  });

  test('the heading may be written in another case, with a colon or closing marks', () => {
    expect(named('## BLOCKED BY:\r\n#5\r\n')).toEqual([5]);
    expect(named('## Blocked by ##\n#5')).toEqual([5]);
  });

  test('the section ends at the next heading of the same or a higher level', () => {
    expect(named('#3\n## Blocked by\n#5\n### Later\n#6\n## Notes\n#7')).toEqual([5, 6]);
    expect(named('## Blocked by\n#5\n# Notes\n#7')).toEqual([5]);
    expect(named('## Blocked by\n#5\n\nNotes\n-----\n#7')).toEqual([5]);
    // A rule under a list is not a heading.
    expect(named('## Blocked by\n- #5\n---\n#7')).toEqual([5, 7]);
  });

  test('text in code or in an HTML comment does not count', () => {
    expect(named('## Blocked by\n`#5` ``#6``\n<!-- #7\n#8 -->\n#9')).toEqual([9]);
    expect(named('## Blocked by\n```sh\n#5\n```\n#9')).toEqual([9]);
    expect(named('## Blocked by\n- a\n    ~~~\n    #5\n    ~~~\n- #9')).toEqual([9]);
    // A block left open runs to the end, as it is shown.
    expect(named('## Blocked by\n#9\n```\n#5')).toEqual([9]);
    // A section written inside a block is not a section.
    expect(named('```\n## Blocked by\n#5\n```\n')).toEqual([]);
    // Three marks closed on their own line are a code span, not a block.
    expect(named('## Blocked by\n```#5```\n#9')).toEqual([9]);
  });

  test('a full reference counts only for this repository', () => {
    expect(named('## Blocked by\nO/R#5, other/lib#6, o/r-two#7')).toEqual([5]);
  });

  test("an issue's address counts only for this repository", () => {
    const body = [
      '## Blocked by',
      '- https://github.com/o/r/issues/5#issuecomment-99',
      '- https://github.com/other/lib/issues/6',
      '- [#7](https://github.com/other/lib/issues/7)',
      '- [the parser](https://github.com/o/r/issues/8)',
    ].join('\n');
    expect(named(body)).toEqual([5, 8]);
  });

  test('a long list is cut', () => {
    const many = Array.from({ length: 200 }, (_, i) => `#${i + 2}`).join(' ');
    expect(named(`## Blocked by\n${many}`)).toHaveLength(MAX_NAMED_BLOCKERS);
  });

  test('a large hostile text is read quickly', () => {
    const started = performance.now();
    for (const piece of ['[', '[](https:', '`', '<!--', 'a/', '#', '> ', '- ']) {
      named(`## Blocked by\n${piece.repeat(65_000 / piece.length)}`);
    }
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
