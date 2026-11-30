import type { PRSortKey } from '@funny/shared';

import { SortMenu } from '@/components/ui/filter-menu';

const SORT_KEYS: PRSortKey[] = [
  'newest',
  'oldest',
  'recently-updated',
  'least-recently-updated',
  'most-commented',
];

/**
 * The Sort menu of a GitHub list (issues, pull requests): GitHub's sort orders,
 * each labelled by the list. Its trigger is `<testIdPrefix>-sort-trigger` and
 * each choice `<testIdPrefix>-sort-<key>`.
 */
export function GitHubSortMenu({
  testIdPrefix,
  value,
  labelOf,
  onChange,
}: {
  testIdPrefix: string;
  value: PRSortKey;
  labelOf: (key: PRSortKey) => string;
  onChange: (sort: PRSortKey) => void;
}) {
  return (
    <SortMenu
      testId={`${testIdPrefix}-sort-trigger`}
      value={value}
      choices={SORT_KEYS.map((key) => ({
        value: key,
        label: labelOf(key),
        testId: `${testIdPrefix}-sort-${key}`,
      }))}
      onChange={(next) => {
        const sort = SORT_KEYS.find((key) => key === next);
        if (sort) onChange(sort);
      }}
    />
  );
}
