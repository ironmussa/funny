import { ArrowLeft, ChevronRight, Search, X } from 'lucide-react';
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';

import type { SettingId, SettingsScope } from '@/components/settings/settings-index';
import { CrossSurfaceHint } from '@/components/settings/SettingsNavFilter';
import {
  useSettingsSearch,
  useSettingsTranslators,
  type OtherSettingsSurface,
  type SettingsNavPage,
} from '@/components/settings/use-settings-filter';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useSettingsFilterStore } from '@/stores/settings-filter-store';

/**
 * The two screens the mobile settings share (a project's and funny's own): the
 * list of pages, and the header of the page opened from it.
 */

interface HeaderProps {
  /** What the page belongs to: a project's name, or "Settings". */
  root: string;
  /** The current page; absent when the root is the whole title. */
  current?: string;
  onBack: () => void;
  /** Makes the root a link back to the list. */
  onRoot?: () => void;
  /** `data-testid` prefix. */
  testId: string;
}

export function MobileSettingsHeader({ root, current, onBack, onRoot, testId }: HeaderProps) {
  const { t } = useTranslation();
  return (
    <header className="border-border flex h-14 shrink-0 items-center gap-2 border-b px-4">
      <button
        type="button"
        onClick={onBack}
        aria-label={t('common.back', 'Back')}
        className="hover:bg-accent -ml-1 rounded p-1"
        data-testid={`${testId}-back`}
      >
        <ArrowLeft className="icon-lg" />
      </button>
      <Breadcrumb className="min-w-0 flex-1">
        <BreadcrumbList className="flex-nowrap">
          <BreadcrumbItem className={current ? undefined : 'min-w-0'}>
            {!current && <BreadcrumbPage truncate>{root}</BreadcrumbPage>}
            {current && !onRoot && <span className="text-muted-foreground">{root}</span>}
            {current && onRoot && (
              <BreadcrumbLink asChild className="cursor-pointer">
                <button
                  type="button"
                  className="truncate"
                  onClick={onRoot}
                  data-testid={`${testId}-crumb-root`}
                >
                  {root}
                </button>
              </BreadcrumbLink>
            )}
          </BreadcrumbItem>
          {current && (
            <>
              <BreadcrumbSeparator />
              <BreadcrumbItem className="min-w-0">
                <BreadcrumbPage truncate>{current}</BreadcrumbPage>
              </BreadcrumbItem>
            </>
          )}
        </BreadcrumbList>
      </Breadcrumb>
    </header>
  );
}

interface ListProps {
  scope: SettingsScope;
  /** Pages this user can open, in order (already gated). */
  pages: readonly SettingsNavPage[];
  openPage: (id: string) => void;
  /** The other settings surface, when it can be opened from here. */
  other?: OtherSettingsSurface;
  /** Held by the caller, so it is still there when the user comes back from a page. */
  query: string;
  onQueryChange: (query: string) => void;
  /** `data-testid` prefix of the rows. */
  testId: string;
}

/**
 * The pages of a settings surface under a search field. Searching works as in
 * the desktop sidebar (openspec `settings-filter`): it also lists the settings
 * inside each page, and tapping one opens its page scrolled to it.
 */
export function MobileSettingsList({
  scope,
  pages,
  openPage,
  other,
  query,
  onQueryChange,
  testId,
}: ListProps) {
  const { t } = useTranslation();
  const tr = useSettingsTranslators();
  const setFocusId = useSettingsFilterStore((s) => s.setFocusId);
  const search = useSettingsSearch({ scope, pages, query, other: other ?? null });
  const searching = search.normalized !== '';
  const rows = searching ? search.results : pages.map((page) => ({ page, elements: [] }));

  const open = (pageId: string, settingId: SettingId | null) => {
    setFocusId(settingId);
    openPage(pageId);
  };

  return (
    <>
      <MobileSettingsSearchField query={query} onQueryChange={onQueryChange} />
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col p-2">
          {rows.map(({ page, elements }) => (
            <Fragment key={page.id}>
              <PageRow page={page} onOpen={() => open(page.id, null)} testId={testId} />
              {elements.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => open(page.id, entry.id)}
                  data-testid={`mobile-settings-result-${entry.id}`}
                  className="hover:bg-accent active:bg-accent text-muted-foreground rounded-md py-2.5 pr-3 pl-10 text-left text-sm"
                >
                  {tr.t(entry.title, entry.titleDefault ?? entry.title)}
                </button>
              ))}
            </Fragment>
          ))}
          {searching && rows.length === 0 && (
            <p
              className="text-muted-foreground px-3 py-3 text-sm"
              data-testid="mobile-settings-search-empty"
            >
              {t('settings.filter.noResults', { defaultValue: 'No settings match' })}
            </p>
          )}
          {other && search.otherCount > 0 && (
            <CrossSurfaceHint
              scope={other.scope}
              count={search.otherCount}
              onOpen={search.openOther}
            />
          )}
        </div>
      </ScrollArea>
    </>
  );
}

function MobileSettingsSearchField({
  query,
  onQueryChange,
}: Pick<ListProps, 'query' | 'onQueryChange'>) {
  const { t } = useTranslation();
  const placeholder = t('settings.filter.placeholder', { defaultValue: 'Search settings…' });
  return (
    <div className="border-border relative shrink-0 border-b px-4 py-2">
      <Search className="icon-sm text-muted-foreground pointer-events-none absolute top-1/2 left-6.5 -translate-y-1/2" />
      <Input
        size="lg"
        inset="icon-both"
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        // The results are already listed: the keyboard's search key only hides it.
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        enterKeyHint="search"
        autoComplete="off"
        placeholder={placeholder}
        aria-label={placeholder}
        data-testid="mobile-settings-search"
      />
      {query && (
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => onQueryChange('')}
          aria-label={t('common.clear', 'Clear')}
          className="absolute top-1/2 right-5 -translate-y-1/2"
          data-testid="mobile-settings-search-clear"
        >
          <X className="icon-sm" />
        </Button>
      )}
    </div>
  );
}

function PageRow({
  page,
  onOpen,
  testId,
}: {
  page: SettingsNavPage;
  onOpen: () => void;
  testId: string;
}) {
  const PageIcon = page.icon;
  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid={`${testId}-${page.id}`}
      className="hover:bg-accent active:bg-accent flex items-center gap-3 rounded-md px-3 py-3 text-left"
    >
      <PageIcon className="icon-base text-muted-foreground shrink-0" />
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{page.label}</span>
      <ChevronRight className="icon-sm text-muted-foreground shrink-0" />
    </button>
  );
}
