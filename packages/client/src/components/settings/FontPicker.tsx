import {
  type FontChoice,
  installedFontChoice,
  installedFontFamily,
} from '@funny/client-core/stores/preferences';
import { Check, ChevronDown, HardDrive } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { toast } from '@/components/ui/toast';
import { FONT_CATALOG, type CatalogFont } from '@/lib/font-catalog';
import { canvasMeasurer, isFamilyAvailable, isMonospaceFamily } from '@/lib/font-detection';
import {
  catalogFontFor,
  isMonospaceSlot,
  SLOT_CATEGORIES,
  type FontSlot,
} from '@/lib/font-families';
import { cn } from '@/lib/utils';
import { installedFonts, type InstalledFontsError } from '@/platform/web/installed-fonts';

/** How many installed fonts the list draws at once; typing narrows it. */
const MAX_INSTALLED_ROWS = 150;
/** Characters that are easy to confuse in a code font. */
const MONO_SAMPLE = '0O 1lI {}=> !=';

type InstalledState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; families: string[] }
  | { status: 'failed'; reason: InstalledFontsError };

/**
 * The installed fonts, listed silently when that needs no prompt (the desktop
 * app, a permission granted before) and otherwise on `request`, which must run
 * from a user gesture.
 */
function useInstalledFontList(open: boolean) {
  const [state, setState] = useState<InstalledState>(() =>
    installedFonts.isSupported() ? { status: 'idle' } : { status: 'failed', reason: 'unsupported' },
  );
  const request = useCallback(() => {
    setState({ status: 'loading' });
    void installedFonts.list().match(
      (families) => setState({ status: 'ready', families }),
      (reason) => setState({ status: 'failed', reason }),
    );
  }, []);
  useEffect(() => {
    if (!open || state.status !== 'idle') return;
    let cancelled = false;
    void installedFonts.canListSilently().then((silent) => {
      if (silent && !cancelled) request();
    });
    return () => {
      cancelled = true;
    };
  }, [open, state.status, request]);
  return { state, request };
}

/** Fetch the catalog fonts a slot offers, so the list can draw each in its own face. */
function useCatalogPreviews(open: boolean, fonts: readonly CatalogFont[]) {
  useEffect(() => {
    if (!open) return;
    for (const font of fonts) void font.load?.();
  }, [open, fonts]);
}

/** The `--font-preview` value that draws an option in its own family. */
function previewFamily(family: string | undefined): string | undefined {
  return family ? `"${family}"` : undefined;
}

/** Draws its text in `--font-preview` when set, the inherited font otherwise. */
const PREVIEW_CLASS = 'font-[family-name:var(--font-preview,inherit)]';

/** A check run before a font is accepted for a monospace slot. */
function refuseProportional(family: string): boolean {
  const measurer = canvasMeasurer();
  if (!measurer || !isFamilyAvailable(measurer, family)) return false;
  return !isMonospaceFamily(measurer, family);
}

export interface FontPickerProps {
  slot: FontSlot;
  value: FontChoice;
  onChange: (choice: FontChoice) => void;
  testId: string;
}

/**
 * Pick a font for one slot: the theme's or the system's, a bundled catalog
 * font, or a font installed on this computer (listed when the platform can,
 * typed by name otherwise). Each option is drawn in its own font.
 */
export function FontPicker({ slot, value, onChange, testId }: FontPickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const catalog = useMemo(
    () => FONT_CATALOG.filter((font) => SLOT_CATEGORIES[slot].includes(font.category)),
    [slot],
  );
  useCatalogPreviews(open, catalog);
  const installed = useInstalledFontList(open);
  const mono = isMonospaceSlot(slot);
  const defaults = defaultChoices(slot, t);

  const query = search.trim();
  const needle = query.toLowerCase();
  const matches = (label: string) => needle === '' || label.toLowerCase().includes(needle);
  const installedMatches =
    installed.state.status === 'ready'
      ? installed.state.families.filter((family) => matches(family))
      : [];
  const visibleDefaults = defaults.filter((option) => matches(option.label));
  const visibleCatalog = catalog.filter((font) => matches(font.label));
  const exactMatch =
    catalog.some((font) => font.label.toLowerCase() === needle) ||
    installedMatches.some((family) => family.toLowerCase() === needle);

  const choose = (choice: FontChoice) => {
    if (mono && refusedAsProportional(choice, t)) return;
    onChange(choice);
    setOpen(false);
    setSearch('');
  };

  const current = currentLabel(value, slot, defaults);

  return (
    <div className="flex flex-col items-end gap-1">
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setSearch('');
        }}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            data-testid={testId}
            className="border-input hover:bg-accent/50 inline-flex w-[200px] items-center justify-between gap-2 rounded-md border bg-transparent px-3 py-1.5 text-sm"
          >
            <span
              className={cn('truncate', PREVIEW_CLASS)}
              style={{ '--font-preview': previewFamily(current.family) }}
            >
              {current.label}
            </span>
            <ChevronDown className="icon-xs shrink-0 opacity-50" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" padding="none" className="w-[300px]">
          <Command shouldFilter={false}>
            <CommandInput
              value={search}
              onValueChange={setSearch}
              placeholder={t('settings.fontSearch', 'Search or type a font name')}
              textSize="xs"
              className="h-9"
              data-testid={`${testId}-search`}
            />
            <CommandList className="max-h-[320px]">
              {visibleDefaults.length > 0 && (
                <CommandGroup heading={t('settings.fontGroupDefault', 'Default')}>
                  {visibleDefaults.map((option) => (
                    <FontOption
                      key={option.choice}
                      value={`default:${option.choice}`}
                      label={option.label}
                      selected={value === option.choice}
                      onSelect={() => choose(option.choice)}
                      testId={`${testId}-${option.choice}`}
                    />
                  ))}
                </CommandGroup>
              )}
              {visibleCatalog.length > 0 && (
                <CommandGroup heading={t('settings.fontGroupBundled', 'Included with funny')}>
                  {visibleCatalog.map((font) => (
                    <FontOption
                      key={font.id}
                      value={`catalog:${font.id}`}
                      label={font.label}
                      family={font.family}
                      sample={mono ? MONO_SAMPLE : undefined}
                      selected={value === font.id}
                      onSelect={() => choose(font.id)}
                      testId={`${testId}-${font.id}`}
                    />
                  ))}
                </CommandGroup>
              )}
              <InstalledFontsGroup
                installed={installed}
                families={installedMatches}
                query={exactMatch ? '' : query}
                sample={mono ? MONO_SAMPLE : undefined}
                value={value}
                onChoose={choose}
                testId={testId}
              />
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      <MissingFontNote value={value} testId={testId} />
    </div>
  );
}

type Translate = ReturnType<typeof useTranslation>['t'];

/** A choice of the Default group and its label. */
interface DefaultChoice {
  choice: FontChoice;
  label: string;
}

/** The first choice of a slot's Default group: its parent slot, or the theme's font. */
function firstDefault(slot: FontSlot, t: Translate): DefaultChoice {
  switch (slot) {
    case 'reading':
      return {
        choice: 'inherit',
        label: t('settings.fontSameAsInterface', 'Same as interface font'),
      };
    case 'terminal':
      return { choice: 'inherit', label: t('settings.fontSameAsCode', 'Same as code font') };
    default:
      return { choice: 'theme', label: t('settings.fontThemeDefault', 'Theme default') };
  }
}

/** The choices of a slot's Default group. */
function defaultChoices(slot: FontSlot, t: Translate): DefaultChoice[] {
  const first = firstDefault(slot, t);
  return [first, { choice: 'system', label: t('settings.fontSystem', 'System font') }];
}

/**
 * Whether a choice for a monospace slot names an installed proportional font,
 * telling the user so.
 */
function refusedAsProportional(choice: FontChoice, t: Translate): boolean {
  const family = installedFontFamily(choice);
  if (!family || !refuseProportional(family)) return false;
  toast.error(t('settings.fontNotMonospace', '“{{font}}” is not monospace', { font: family }), {
    description: t(
      'settings.fontNotMonospaceDesc',
      'Code and terminal fonts must give every character the same width.',
    ),
  });
  return true;
}

/**
 * The "On this computer" group: the button that lists installed fonts (or why
 * they cannot be listed), the matching families, and the typed name.
 */
function InstalledFontsGroup({
  installed,
  families,
  query,
  sample,
  value,
  onChoose,
  testId,
}: {
  installed: ReturnType<typeof useInstalledFontList>;
  families: string[];
  /** The typed name to offer, or `''` when there is none or it is listed already. */
  query: string;
  sample?: string;
  value: FontChoice;
  onChoose: (choice: FontChoice) => void;
  testId: string;
}) {
  const { t } = useTranslation();
  const typed = query === '' ? null : installedFontChoice(query);
  return (
    <CommandGroup heading={t('settings.fontGroupInstalled', 'On this computer')}>
      <InstalledFontsStatus installed={installed} testId={testId} />
      {families.slice(0, MAX_INSTALLED_ROWS).map((family) => {
        const choice = installedFontChoice(family);
        if (!choice) return null;
        return (
          <FontOption
            key={family}
            value={`installed:${family}`}
            label={family}
            family={family}
            sample={sample}
            selected={value === choice}
            onSelect={() => onChoose(choice)}
            testId={`${testId}-installed-${family}`}
          />
        );
      })}
      {families.length > MAX_INSTALLED_ROWS && (
        <p className="text-muted-foreground px-2 py-1.5 text-xs">
          {t('settings.fontInstalledMore', '{{count}} more: type to narrow the list', {
            count: families.length - MAX_INSTALLED_ROWS,
          })}
        </p>
      )}
      {typed && (
        <FontOption
          value={`typed:${query}`}
          label={t('settings.fontUseTyped', 'Use “{{font}}”', { font: query })}
          family={query}
          selected={false}
          onSelect={() => onChoose(typed)}
          testId={`${testId}-use-typed`}
        />
      )}
    </CommandGroup>
  );
}

/** The button that lists installed fonts, or what happened when it was asked. */
function InstalledFontsStatus({
  installed,
  testId,
}: {
  installed: ReturnType<typeof useInstalledFontList>;
  testId: string;
}) {
  const { t } = useTranslation();
  const { state } = installed;
  if (state.status === 'idle') {
    return (
      <CommandItem
        value="installed:request"
        onSelect={installed.request}
        textSize="xs"
        data-testid={`${testId}-show-installed`}
      >
        <HardDrive className="icon-xs shrink-0" />
        {t('settings.fontShowInstalled', 'Show installed fonts')}
      </CommandItem>
    );
  }
  if (state.status === 'loading') {
    return (
      <p className="text-muted-foreground px-2 py-1.5 text-xs">
        {t('settings.fontInstalledLoading', 'Reading installed fonts…')}
      </p>
    );
  }
  if (state.status === 'ready') return null;
  return (
    <p
      className="text-muted-foreground px-2 py-1.5 text-xs"
      data-testid={`${testId}-installed-unavailable`}
    >
      {state.reason === 'denied'
        ? t(
            'settings.fontInstalledDenied',
            'The browser did not allow listing your fonts. Type a font name above to use it.',
          )
        : t(
            'settings.fontInstalledUnsupported',
            'This browser cannot list your fonts. Type a font name above to use it.',
          )}
    </p>
  );
}

function FontOption({
  value,
  label,
  family,
  sample,
  selected,
  onSelect,
  testId,
}: {
  value: string;
  label: string;
  family?: string;
  sample?: string;
  selected: boolean;
  onSelect: () => void;
  testId: string;
}) {
  return (
    <CommandItem value={value} onSelect={onSelect} textSize="xs" data-testid={testId}>
      <Check className={cn('icon-xs shrink-0', selected ? 'opacity-100' : 'opacity-0')} />
      <span
        className={cn('flex-1 truncate text-sm', PREVIEW_CLASS)}
        style={{ '--font-preview': previewFamily(family) }}
      >
        {label}
      </span>
      {sample && (
        <span
          className={cn('text-muted-foreground shrink-0 text-xs', PREVIEW_CLASS)}
          style={{ '--font-preview': previewFamily(family) }}
        >
          {sample}
        </span>
      )}
    </CommandItem>
  );
}

/** The trigger's text and the family it is drawn in. */
interface ChoiceLabel {
  label: string;
  family?: string;
}

function currentLabel(
  value: FontChoice,
  slot: FontSlot,
  defaults: readonly DefaultChoice[],
): ChoiceLabel {
  const preset = defaults.find((option) => option.choice === value);
  if (preset) return { label: preset.label };
  const installed = installedFontFamily(value);
  if (installed) return { label: installed, family: installed };
  const font = catalogFontFor(value, slot);
  if (font) return { label: font.label, family: font.family };
  return { label: defaults[0].label };
}

/** Says so when the installed font chosen for a slot is not on this computer. */
function MissingFontNote({ value, testId }: { value: FontChoice; testId: string }) {
  const { t } = useTranslation();
  const family = installedFontFamily(value);
  const missing = useMemo(() => {
    if (!family) return false;
    const measurer = canvasMeasurer();
    return measurer ? !isFamilyAvailable(measurer, family) : false;
  }, [family]);
  if (!missing || !family) return null;
  return (
    <p className="text-destructive text-xs" data-testid={`${testId}-missing`}>
      {t('settings.fontMissing', '{{font}} is not installed on this computer', { font: family })}
    </p>
  );
}
