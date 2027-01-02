import {
  parseProjectThreadsLimit,
  PROJECT_THREADS_LIMITS,
} from '@funny/client-core/stores/preferences';
import { Check } from 'lucide-react';
import { useTheme } from 'next-themes';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { PromptModelVisibilitySettings } from '@/components/PromptModelVisibilitySettings';
import { AgentThreadModelsSetting } from '@/components/settings/AgentThreadModelsSetting';
import { AutoModelSettings } from '@/components/settings/AutoModelSettings';
import { FontPicker } from '@/components/settings/FontPicker';
import { SettingAnchor, SettingRow, SettingsSection } from '@/components/settings/SettingRow';
import { UtilityModelSettings } from '@/components/settings/UtilityModelSettings';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { updateProfile } from '@/data/profile/actions';
import { cn } from '@/lib/utils';
import { type FontChoice, type FontSize, useSettingsStore } from '@/stores/settings-store';

import { toastSettingsSaved } from './preferences-hooks';

interface ThemeOption {
  value: string;
  label: string;
  colors: { bg: string; sidebar: string; accent: string; fg: string };
}

const THEME_OPTIONS: ThemeOption[] = [
  {
    value: 'one-dark',
    label: 'settings.themes.oneDark',
    colors: { bg: '#252931', sidebar: '#1e2127', accent: '#528bff', fg: '#b8beca' },
  },
  {
    value: 'dracula',
    label: 'settings.themes.dracula',
    colors: { bg: '#282A36', sidebar: '#21222C', accent: '#BD93F9', fg: '#F8F8F2' },
  },
  {
    value: 'github-dark',
    label: 'settings.themes.githubDark',
    colors: { bg: '#0d1117', sidebar: '#010409', accent: '#2f81f7', fg: '#e6edf3' },
  },
  {
    value: 'night-owl',
    label: 'settings.themes.nightOwl',
    colors: { bg: '#011627', sidebar: '#01111d', accent: '#7e57c2', fg: '#d6deeb' },
  },
  {
    value: 'catppuccin',
    label: 'settings.themes.catppuccin',
    colors: { bg: '#1e1e2e', sidebar: '#181825', accent: '#89b4fa', fg: '#cdd6f4' },
  },
  {
    value: 'sunrise',
    label: 'settings.themes.sunrise',
    colors: { bg: '#FAFAFA', sidebar: '#F5F5F5', accent: '#171717', fg: '#171717' },
  },
  {
    value: 'monochrome',
    label: 'settings.themes.monochrome',
    colors: { bg: '#ffffff', sidebar: '#f7f7f7', accent: '#000000', fg: '#000000' },
  },
  {
    value: 'monochrome-dark',
    label: 'settings.themes.monochromeDark',
    colors: { bg: '#121212', sidebar: '#0d0d0d', accent: '#ededed', fg: '#ededed' },
  },
  {
    value: 'minimal',
    label: 'settings.themes.minimal',
    colors: { bg: '#0a0a0a', sidebar: '#050505', accent: '#5fa8f5', fg: '#ededed' },
  },
];

function ThemeCard({
  option,
  selected,
  onClick,
  t,
}: {
  option: ThemeOption;
  selected: boolean;
  onClick: () => void;
  t: (key: string) => string;
}) {
  const { bg, sidebar, accent, fg } = option.colors;
  return (
    <button
      onClick={onClick}
      data-testid={`preferences-theme-${option.value}`}
      className={cn(
        'relative flex flex-col overflow-hidden rounded-lg border-2 transition-colors',
        selected ? 'border-primary' : 'border-border/50 hover:border-border',
      )}
    >
      <div
        className="flex h-16 bg-[color:var(--theme-preview-bg)]"
        style={{
          '--theme-preview-bg': bg,
          '--theme-preview-sidebar': sidebar,
          '--theme-preview-fg': fg,
          '--theme-preview-accent': accent,
          '--theme-preview-border': `${fg}15`,
        }}
      >
        <div className="w-5 border-r border-[color:var(--theme-preview-border)] bg-[color:var(--theme-preview-sidebar)]" />
        <div className="flex flex-1 flex-col gap-1 p-2">
          <div className="h-1.5 w-10 rounded-full bg-[color:var(--theme-preview-fg)] opacity-70" />
          <div className="h-1.5 w-14 rounded-full bg-[color:var(--theme-preview-fg)] opacity-30" />
          <div className="h-1.5 w-8 rounded-full bg-[color:var(--theme-preview-accent)]" />
        </div>
      </div>
      <div className="flex items-center justify-between px-2.5 py-1.5">
        <span className="text-xs font-medium">{t(option.label)}</span>
        {selected && <Check className="icon-xs text-primary" />}
      </div>
    </button>
  );
}

function ThemeGrid() {
  const { t } = useTranslation();
  const { theme, setTheme } = useTheme();
  const activeTheme = theme ?? 'one-dark';

  const handleThemeChange = useCallback(
    (value: string) => {
      setTheme(value);
      void updateProfile({ theme: value });
      toastSettingsSaved(t);
    },
    [setTheme, t],
  );

  return (
    <div className="grid grid-cols-3 gap-2">
      {THEME_OPTIONS.map((opt) => (
        <ThemeCard
          key={opt.value}
          option={opt}
          selected={activeTheme === opt.value}
          onClick={() => handleThemeChange(opt.value)}
          t={t}
        />
      ))}
    </div>
  );
}

function FontSizeCard() {
  const { t } = useTranslation();
  const fontSize = useSettingsStore((s) => s.fontSize);
  const setFontSize = useSettingsStore((s) => s.setFontSize);

  const handleFontSizeChange = useCallback(
    (v: string) => {
      // SAFETY: v comes from this Select, whose items are only the FontSize values.
      setFontSize(v as FontSize);
      toastSettingsSaved(t);
    },
    [setFontSize, t],
  );

  return (
    <div className="settings-card">
      <SettingRow
        settingId="appearance.font-size"
        title={t('settings.fontSize')}
        description={t('settings.fontSizeDesc')}
      >
        <Select value={fontSize} onValueChange={handleFontSizeChange}>
          <SelectTrigger className="w-[140px]" data-testid="preferences-font-size-select">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="small">{t('settings.fontSizeSmall')}</SelectItem>
            <SelectItem value="default">{t('settings.fontSizeDefault')}</SelectItem>
            <SelectItem value="large">{t('settings.fontSizeLarge')}</SelectItem>
            <SelectItem value="extra-large">{t('settings.fontSizeExtraLarge')}</SelectItem>
          </SelectContent>
        </Select>
      </SettingRow>
    </div>
  );
}

function FontFamilyCard() {
  const { t } = useTranslation();
  const uiFont = useSettingsStore((s) => s.uiFont);
  const monoFont = useSettingsStore((s) => s.monoFont);
  const readingFont = useSettingsStore((s) => s.readingFont);
  const terminalFont = useSettingsStore((s) => s.terminalFont);
  const codeLigatures = useSettingsStore((s) => s.codeLigatures);
  const setUiFont = useSettingsStore((s) => s.setUiFont);
  const setMonoFont = useSettingsStore((s) => s.setMonoFont);
  const setReadingFont = useSettingsStore((s) => s.setReadingFont);
  const setTerminalFont = useSettingsStore((s) => s.setTerminalFont);
  const setCodeLigatures = useSettingsStore((s) => s.setCodeLigatures);
  const saved = (apply: (choice: FontChoice) => void) => (choice: FontChoice) => {
    apply(choice);
    toastSettingsSaved(t);
  };

  return (
    <div className="settings-card">
      <SettingRow
        settingId="appearance.ui-font"
        title={t('settings.uiFont', 'Interface font')}
        description={t('settings.uiFontDesc', 'Font for menus, labels and buttons')}
      >
        <FontPicker
          slot="ui"
          value={uiFont}
          onChange={saved(setUiFont)}
          testId="preferences-ui-font-select"
        />
      </SettingRow>
      <SettingRow
        settingId="appearance.reading-font"
        title={t('settings.readingFont', 'Reading font')}
        description={t('settings.readingFontDesc', 'Font for chat messages and rendered markdown')}
      >
        <FontPicker
          slot="reading"
          value={readingFont}
          onChange={saved(setReadingFont)}
          testId="preferences-reading-font-select"
        />
      </SettingRow>
      <SettingRow
        settingId="appearance.mono-font"
        title={t('settings.monoFont', 'Code font')}
        description={t('settings.monoFontDesc', 'Font for code, diffs and editors')}
      >
        <FontPicker
          slot="code"
          value={monoFont}
          onChange={saved(setMonoFont)}
          testId="preferences-mono-font-select"
        />
      </SettingRow>
      <SettingRow
        settingId="appearance.terminal-font"
        title={t('settings.terminalFont', 'Terminal font')}
        description={t(
          'settings.terminalFontDesc',
          'Font for terminals, for example a Nerd Font for prompt icons',
        )}
      >
        <FontPicker
          slot="terminal"
          value={terminalFont}
          onChange={saved(setTerminalFont)}
          testId="preferences-terminal-font-select"
        />
      </SettingRow>
      <SettingRow
        settingId="appearance.code-ligatures"
        title={t('settings.codeLigatures', 'Code ligatures')}
        description={t(
          'settings.codeLigaturesDesc',
          'Join sequences like => and != into one symbol in editors, diffs and code blocks, when the code font has ligatures. Terminals never use them.',
        )}
      >
        <Switch
          checked={codeLigatures}
          onCheckedChange={(checked) => {
            setCodeLigatures(checked);
            toastSettingsSaved(t);
          }}
          data-testid="preferences-code-ligatures-toggle"
        />
      </SettingRow>
    </div>
  );
}

function ThreadListCard() {
  const { t } = useTranslation();
  const limit = useSettingsStore((s) => s.projectThreadsLimit);
  const setLimit = useSettingsStore((s) => s.setProjectThreadsLimit);

  return (
    <div className="settings-card">
      <SettingRow
        settingId="appearance.project-threads-limit"
        title={t('settings.projectThreadsLimit')}
        description={t('settings.projectThreadsLimitDesc')}
      >
        <Select
          value={String(limit)}
          onValueChange={(value) => {
            setLimit(parseProjectThreadsLimit(value));
            toastSettingsSaved(t);
          }}
        >
          <SelectTrigger
            className="w-[140px]"
            aria-label={t('settings.projectThreadsLimit')}
            data-testid="preferences-project-threads-limit-select"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PROJECT_THREADS_LIMITS.map((option) => (
              <SelectItem
                key={option}
                value={String(option)}
                data-testid={`preferences-project-threads-limit-${option}`}
              >
                {option}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingRow>
    </div>
  );
}

/** Settings > Appearance: theme, fonts, font size and the thread list. */
export function AppearancePreferencesSection() {
  const { t } = useTranslation();
  return (
    <>
      <SettingAnchor settingId="appearance.theme" className="rounded-lg">
        <p className="text-muted-foreground px-1 pb-3 text-sm">{t('settings.themeDesc')}</p>
        <ThemeGrid />
      </SettingAnchor>
      <SettingsSection settingId="appearance.fonts" className="mt-6">
        {t('settings.fonts', 'Fonts')}
      </SettingsSection>
      <FontFamilyCard />
      <div className="mt-3">
        <FontSizeCard />
      </div>
      <SettingsSection settingId="appearance.thread-list" className="mt-6">
        {t('settings.threadList')}
      </SettingsSection>
      <ThreadListCard />
      <SettingsSection settingId="appearance.experimental" className="mt-6">
        {t('settings.experimental', 'Experimental')}
      </SettingsSection>
    </>
  );
}

/** Settings > Models: which models the prompt picker offers, which ones agents may choose, and the utility model. */
export function ModelsPreferencesSection() {
  const { t } = useTranslation();
  return (
    <>
      <p className="text-muted-foreground px-1 pb-3 text-sm">
        {t('settings.promptModelVisibilityDesc')}
      </p>
      <div className="settings-card overflow-visible!">
        <PromptModelVisibilitySettings showHeader={false} />
      </div>
      <AgentThreadModelsSetting />
      <AutoModelSettings />
      <UtilityModelSettings />
    </>
  );
}
