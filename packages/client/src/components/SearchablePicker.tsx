import { findTextSearchMatches, normalizeSearchText } from '@funny/shared/lib/text-search';
import { useVirtualizer } from '@tanstack/react-virtual';
import { GitBranch, Check, Plus, ChevronDown, FolderGit2, Search } from 'lucide-react';
import { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { Input } from '@/components/ui/input';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useIsMobile } from '@/hooks/use-mobile';
import { cn } from '@/lib/utils';

import { PromptSelectionDrawer } from './PromptSelectionDrawer';
import type { SearchablePickerItem } from './searchable-picker/PickerItemRow';
import { PickerList } from './searchable-picker/PickerList';

const ITEM_HEIGHT = 32;

export function SearchablePicker({
  mobilePresentation,
  ...props
}: React.ComponentProps<typeof SearchablePickerContent> & { mobilePresentation?: 'drawer' }) {
  const isMobile = useIsMobile();
  const mobile = mobilePresentation === 'drawer' && isMobile;
  return <SearchablePickerContent key={mobile ? 'mobile' : 'desktop'} {...props} mobile={mobile} />;
}

/**
 * The stock picker trigger. Rest props (incl. React 19's `ref`) are spread onto
 * the button so it works as a Radix `asChild` trigger.
 */
function DefaultPickerTrigger({
  testId,
  className,
  mobile,
  icon,
  displayValue,
  title,
  ...rest
}: {
  testId?: string;
  className?: string;
  mobile?: boolean;
  icon?: React.ReactNode;
  displayValue: React.ReactNode;
  title?: string;
} & Omit<React.ComponentProps<'button'>, 'title'>) {
  return (
    <button
      {...rest}
      type="button"
      data-testid={testId}
      className={cn(
        className ??
          'text-muted-foreground hover:bg-muted hover:text-foreground flex max-w-[300px] items-center gap-1 truncate rounded px-2 py-1 text-xs transition-colors',
        mobile && 'min-h-[48px] min-w-0 max-w-full text-sm',
      )}
      tabIndex={mobile ? 0 : -1}
    >
      {icon ?? <GitBranch className="icon-xs shrink-0" />}
      {title ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="min-w-0 flex-1 truncate text-left font-mono">{displayValue}</span>
          </TooltipTrigger>
          <TooltipContent variant="mono">{title}</TooltipContent>
        </Tooltip>
      ) : (
        <span className="min-w-0 flex-1 truncate text-left font-mono">{displayValue}</span>
      )}
      <ChevronDown className="icon-xs shrink-0 opacity-60" />
    </button>
  );
}

function SearchablePickerContent({
  items,
  label,
  displayValue,
  searchPlaceholder,
  noMatchText,
  emptyText,
  loadingText,
  loading,
  onSelect,
  onCopy,
  triggerClassName,
  trigger: customTrigger,
  triggerTitle,
  width = 'w-md',
  side = 'top',
  align = 'start',
  icon,
  testId,
  mobile = false,
  compact = false,
}: {
  items: SearchablePickerItem[];
  label: string;
  displayValue: string;
  searchPlaceholder: string;
  noMatchText: string;
  emptyText?: string;
  loadingText?: string;
  loading?: boolean;
  onSelect: (key: string) => void;
  onCopy?: (key: string) => void;
  triggerClassName?: string;
  trigger?: React.ReactElement;
  triggerTitle?: string;
  width?: string;
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
  icon?: React.ReactNode;
  testId?: string;
  mobile?: boolean;
  /** A shorter list, for a picker inside a dialog. */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    if (!search) return items;
    const q = normalizeSearchText(search);
    return items
      .filter(
        (item) =>
          (mobile && item.alwaysVisibleOnMobile) || findTextSearchMatches(item.label, q).length > 0,
      )
      .sort((a, b) => {
        if (mobile && a.alwaysVisibleOnMobile !== b.alwaysVisibleOnMobile) {
          return a.alwaysVisibleOnMobile ? -1 : 1;
        }
        const aLower = normalizeSearchText(a.label);
        const bLower = normalizeSearchText(b.label);
        const aStartsWith = aLower.startsWith(q) ? 0 : 1;
        const bStartsWith = bLower.startsWith(q) ? 0 : 1;
        if (aStartsWith !== bStartsWith) return aStartsWith - bStartsWith;
        return aLower.length - bLower.length || aLower.localeCompare(bLower);
      });
  }, [items, search, mobile]);

  const rowVirtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => (mobile ? 48 : ITEM_HEIGHT),
    overscan: 10,
  });

  // Reset highlight when filtered list changes
  useEffect(() => {
    setHighlightIndex(-1);
  }, [search]);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setSearch('');
      setHighlightIndex(-1);
      return;
    }

    // Wait for the open popover content to mount before measuring it.
    requestAnimationFrame(() => {
      rowVirtualizer.measure();
      if (!search) {
        const selectedIndex = filtered.findIndex((item) => item.isSelected);
        if (selectedIndex >= 0) {
          rowVirtualizer.scrollToIndex(selectedIndex, { align: 'center' });
        }
      }
    });
  };

  const scrollToIndex = useCallback(
    (index: number) => {
      // Schedule scroll after React has re-rendered so the virtualizer
      // has the updated highlightIndex and can render the target row.
      requestAnimationFrame(() => {
        rowVirtualizer.scrollToIndex(index, { align: 'auto' });
      });
    },
    [rowVirtualizer],
  );

  const handleSearchKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length > 0) {
        const next = highlightIndex < filtered.length - 1 ? highlightIndex + 1 : 0;
        setHighlightIndex(next);
        scrollToIndex(next);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length > 0) {
        const prev = highlightIndex > 0 ? highlightIndex - 1 : filtered.length - 1;
        setHighlightIndex(prev);
        scrollToIndex(prev);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (highlightIndex >= 0 && highlightIndex < filtered.length) {
        onSelect(filtered[highlightIndex].key);
        setOpen(false);
        setSearch('');
      }
    } else if (e.key === 'Escape') {
      setOpen(false);
      setSearch('');
    }
  };

  const handleItemKeyDown = (e: React.KeyboardEvent, i: number) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = i < filtered.length - 1 ? i + 1 : 0;
      setHighlightIndex(next);
      scrollToIndex(next);
      // Keep focus on the search input so keyboard navigation stays consistent
      searchInputRef.current?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = i > 0 ? i - 1 : filtered.length - 1;
      setHighlightIndex(prev);
      scrollToIndex(prev);
      searchInputRef.current?.focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      onSelect(filtered[i].key);
      setOpen(false);
      setSearch('');
    }
  };

  const selectItem = (key: string) => {
    onSelect(key);
    setOpen(false);
    setSearch('');
  };

  const trigger = customTrigger ?? (
    <DefaultPickerTrigger
      testId={testId}
      className={triggerClassName}
      mobile={mobile}
      icon={icon}
      displayValue={displayValue}
      title={triggerTitle}
    />
  );
  const content = (
    <>
      <div className="border-border flex h-9 shrink-0 items-center border-b px-3">
        <Search className="icon-base mr-2 shrink-0 opacity-50" />
        <Input
          ref={searchInputRef}
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={handleSearchKeyDown}
          placeholder={searchPlaceholder}
          aria-label={label}
          variant="bare"
          touch={mobile}
          autoComplete="off"
          className="h-auto w-full"
        />
      </div>
      <PickerList
        listRef={listRef}
        rowVirtualizer={rowVirtualizer}
        items={items}
        filtered={filtered}
        search={search}
        mobile={mobile}
        loading={loading}
        texts={{ loadingText, emptyText, noMatchText }}
        highlightIndex={highlightIndex}
        handlers={{
          onSelect: selectItem,
          onKeyDown: handleItemKeyDown,
          onHighlight: setHighlightIndex,
          onCopy,
        }}
      />
    </>
  );
  if (mobile) {
    return (
      <PromptSelectionDrawer
        title={label}
        trigger={trigger}
        open={open}
        onOpenChange={handleOpenChange}
      >
        {content}
      </PromptSelectionDrawer>
    );
  }
  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        padding="none"
        side={side}
        align={align}
        className={cn(
          // oxlint-disable-next-line shadcn/require-static-classes -- width is a Tailwind class prop from the caller
          width,
          'flex flex-col overflow-hidden',
          compact ? 'max-h-[min(50vh,280px)]' : 'max-h-[min(70vh,520px)]',
        )}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          searchInputRef.current?.focus();
        }}
      >
        {content}
      </PopoverContent>
    </Popover>
  );
}

const CREATE_NEW_BRANCH_KEY = '__create_new_branch__';
const EMPTY_REMOTE_BRANCHES: string[] = [];
const EMPTY_WORKTREE_BRANCHES: ReadonlySet<string> = new Set();

/** A branch row's icon: a worktree's folder when it is checked out in a linked worktree. */
function BranchKindIcon({ inWorktree }: { inWorktree: boolean }) {
  return inWorktree ? (
    <FolderGit2 className="icon-xs text-muted-foreground" aria-hidden />
  ) : (
    <GitBranch className="icon-xs text-muted-foreground" aria-hidden />
  );
}

function suffixTestId(testId: string | undefined, suffix: string): string | undefined {
  return testId ? `${testId}${suffix}` : undefined;
}

export function BranchPicker({
  branches,
  remoteBranches = EMPTY_REMOTE_BRANCHES,
  worktreeBranches = EMPTY_WORKTREE_BRANCHES,
  defaultBranch,
  selected,
  onChange,
  triggerClassName,
  trigger: customTrigger,
  width = 'w-120',
  side = 'top',
  align = 'start',
  extraItems,
  showCopy = true,
  placeholder,
  showCreateNew = false,
  testId,
  mobilePresentation,
  compact,
}: {
  branches: string[];
  remoteBranches?: string[];
  /** Branches checked out in a linked worktree: shown with a worktree icon. */
  worktreeBranches?: ReadonlySet<string>;
  defaultBranch?: string | null;
  selected: string;
  onChange: (branch: string) => void;
  triggerClassName?: string;
  trigger?: React.ReactElement;
  width?: string;
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
  extraItems?: SearchablePickerItem[];
  showCopy?: boolean;
  placeholder?: string;
  showCreateNew?: boolean;
  testId?: string;
  mobilePresentation?: 'drawer';
  /** A shorter list, for a picker inside a dialog. */
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const mobile = mobilePresentation === 'drawer' && isMobile;
  const [creatingNew, setCreatingNew] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const newBranchInputRef = useRef<HTMLInputElement>(null);

  const remoteSet = useMemo(() => new Set(remoteBranches), [remoteBranches]);
  const localSet = useMemo(() => new Set(branches), [branches]);

  const items: SearchablePickerItem[] = useMemo(() => {
    const allBranches: string[] = [...branches];
    for (const r of remoteBranches) {
      if (!localSet.has(r)) allBranches.push(r);
    }
    const branchItems = allBranches
      .map((b) => {
        const badges: string[] = [];
        if (b === defaultBranch) badges.push('default');
        if (remoteSet.has(b)) badges.push('origin');
        const inWorktree = worktreeBranches.has(b);
        return {
          key: b,
          label: b,
          isSelected: b === selected,
          badge: badges.length > 0 ? badges.join(' · ') : undefined,
          icon: <BranchKindIcon inWorktree={inWorktree} />,
        };
      })
      .sort((a, b) => {
        // Default branch always first
        if (a.key === defaultBranch) return -1;
        if (b.key === defaultBranch) return 1;
        return 0;
      });
    if (extraItems) {
      return [...extraItems, ...branchItems];
    }
    return branchItems;
  }, [
    branches,
    remoteBranches,
    worktreeBranches,
    selected,
    extraItems,
    defaultBranch,
    remoteSet,
    localSet,
  ]);

  const handleSelect = useCallback(
    (key: string) => {
      if (key === CREATE_NEW_BRANCH_KEY) {
        setCreatingNew(true);
        setNewBranchName('');
        return;
      }
      setCreatingNew(false);
      onChange(key);
    },
    [onChange],
  );

  const handleConfirmNewBranch = useCallback(() => {
    const trimmed = newBranchName.trim();
    if (!trimmed) return;
    // Sanitize: replace spaces with dashes, remove invalid git branch chars
    const sanitized = trimmed
      .replace(/\s+/g, '-')
      .replace(/[^a-zA-Z0-9/_.-]/g, '')
      .replace(/\.{2,}/g, '.')
      .replace(/^[.-]|[.-]$/g, '');
    if (!sanitized) return;
    setCreatingNew(false);
    setNewBranchName('');
    onChange(sanitized);
  }, [newBranchName, onChange]);

  // Focus the new branch input when entering create mode
  useEffect(() => {
    if (creatingNew) {
      requestAnimationFrame(() => newBranchInputRef.current?.focus());
    }
  }, [creatingNew]);

  const createNewItem = useMemo<SearchablePickerItem | undefined>(
    () =>
      showCreateNew
        ? {
            key: CREATE_NEW_BRANCH_KEY,
            label: t('newThread.createNewBranch', 'Create new branch'),
            isSelected: false,
            alwaysVisibleOnMobile: true,
            icon: <Plus className="icon-xs text-muted-foreground" />,
          }
        : undefined,
    [showCreateNew, t],
  );

  const allItems = useMemo(() => {
    if (!createNewItem) return items;
    return [createNewItem, ...items];
  }, [createNewItem, items]);

  if (creatingNew) {
    return (
      <div className="flex items-center gap-1" data-testid={suffixTestId(testId, '-new')}>
        <Plus className="icon-xs text-muted-foreground shrink-0" />
        <Input
          ref={newBranchInputRef}
          type="text"
          value={newBranchName}
          onChange={(e) => setNewBranchName(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              handleConfirmNewBranch();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setCreatingNew(false);
              setNewBranchName('');
            }
          }}
          onBlur={() => {
            // If the user blurs without entering a name, go back
            if (!newBranchName.trim()) {
              setCreatingNew(false);
              setNewBranchName('');
            }
          }}
          placeholder={t('newThread.newBranchPlaceholder', 'new-branch-name')}
          data-testid={suffixTestId(testId, '-new-input')}
          size="xs"
          mono
          variant="bare-strong"
          touch={mobile}
          className="h-auto w-40"
        />
        <button
          type="button"
          aria-label={t('newThread.confirmNewBranch', 'Create branch')}
          onClick={handleConfirmNewBranch}
          disabled={!newBranchName.trim()}
          data-testid={suffixTestId(testId, '-new-confirm')}
          className={cn(
            'text-muted-foreground hover:bg-muted hover:text-foreground rounded px-1.5 py-0.5 text-xs transition-colors disabled:opacity-40',
            mobile && 'flex size-[48px] items-center justify-center',
          )}
        >
          <Check className="icon-xs" />
        </button>
      </div>
    );
  }

  return (
    <SearchablePicker
      mobilePresentation={mobilePresentation}
      items={allItems}
      label={t('newThread.baseBranch', 'Base branch')}
      displayValue={selected || placeholder || t('newThread.selectBranch')}
      searchPlaceholder={t('newThread.searchBranches', 'Search branches\u2026')}
      noMatchText={t('newThread.noBranchesMatch', 'No branches match')}
      onSelect={handleSelect}
      onCopy={
        showCopy
          ? (label) => {
              if (label === t('newThread.createNewBranch', 'Create new branch')) return;
              navigator.clipboard.writeText(label);
              toast.success('Branch copied');
            }
          : undefined
      }
      triggerClassName={triggerClassName}
      trigger={customTrigger}
      width={width}
      side={side}
      align={align}
      testId={testId}
      compact={compact}
    />
  );
}
