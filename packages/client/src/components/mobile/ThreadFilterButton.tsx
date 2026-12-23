import { ListFilter } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  DEFAULT_MOBILE_THREAD_FILTER,
  useMobileThreadFilterStore,
} from '@/stores/mobile-thread-filter-store';

/** The mobile thread list's filter; it looks pressed while it is not on the default. */
export function ThreadFilterButton() {
  const { t } = useTranslation();
  const filter = useMobileThreadFilterStore((s) => s.filter);
  const setFilter = useMobileThreadFilterStore((s) => s.setFilter);
  const choices = [
    { value: 'active', label: t('sidebar.activeThreads', 'Active') },
    { value: 'done', label: t('kanban.done', 'Done') },
    { value: 'all', label: t('filters.all', 'All') },
  ] as const;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant={filter === DEFAULT_MOBILE_THREAD_FILTER ? 'ghost' : 'pressed'}
          size="icon"
          aria-label={t('filters.filters', 'Filters')}
          data-testid="mobile-thread-filter"
        >
          <ListFilter className="icon-lg" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={filter}
          onValueChange={(next) => {
            const choice = choices.find((c) => c.value === next);
            if (choice) setFilter(choice.value);
          }}
        >
          {choices.map((choice) => (
            <DropdownMenuRadioItem
              key={choice.value}
              value={choice.value}
              closeOnClick
              data-testid={`mobile-thread-filter-${choice.value}`}
            >
              {choice.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
