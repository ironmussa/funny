import { describe, expect, test } from 'bun:test';

import {
  findFirstTextSearchMatch,
  findTextSearchMatches,
  includesSearchText,
  normalizeSearchText,
} from '../../lib/text-search.js';

describe('text search', () => {
  test('matches accents and ñ without requiring them in the query', () => {
    expect(normalizeSearchText('Niña tomó café')).toBe('nina tomo cafe');
    expect(includesSearchText('Niña tomó café', 'nina tomo cafe')).toBeTrue();
  });

  test('returns original-text ranges for accented matches', () => {
    expect(findTextSearchMatches('La niña tomó café', 'nina')).toEqual([{ start: 3, end: 7 }]);
    expect(findTextSearchMatches('cafe\u0301', 'cafe')).toEqual([{ start: 0, end: 5 }]);
  });

  test('keeps case-sensitive searches literal', () => {
    expect(includesSearchText('Niña', 'nina', true)).toBeFalse();
    expect(findTextSearchMatches('Niña niña', 'niña', true)).toEqual([{ start: 5, end: 9 }]);
  });

  test('the first match is the first of all matches', () => {
    const texts = [
      'La niña, otra NIÑA y nina',
      'cafe\u0301 cafe',
      '각각 가',
      'ΟΔΟΣ ΟΔΟΣΑ',
      '1️⃣ İstanbul istanbul',
      '👩‍💻 nina',
      '',
    ];
    const queries = ['nina', 'NIÑA', 'cafe', '가', 'οδοσ', 'ΟΔΟΣ', 'ς', 'istanbul', 'zz', ''];
    for (const text of texts) {
      for (const query of queries) {
        for (const caseSensitive of [false, true]) {
          expect(findFirstTextSearchMatch(text, query, caseSensitive)).toEqual(
            findTextSearchMatches(text, query, caseSensitive)[0],
          );
        }
      }
    }
  });
});
