import type { AgentTemplate } from '@funny/shared';
import { Bot, Check, ChevronDown } from 'lucide-react';
import { memo, useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';

import { ProviderSetupDialog } from '@/components/ProviderSetupDialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useIsMobile } from '@/hooks/use-mobile';
import { getEffortLevels, parseUnifiedModel, type ProviderModelsProblem } from '@/lib/providers';
import { cn } from '@/lib/utils';

import { MobileModeSelect, MobileModelSelect, MobileTemplateSelect } from './MobilePromptSelectors';

// ── Selectors ────────────────────────────────────────────────────

const DesktopModeSelect = memo(function DesktopModeSelect({
  value,
  onChange,
  modes,
}: {
  value: string;
  onChange: (v: string) => void;
  modes: { value: string; label: string }[];
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        data-testid="prompt-mode-select"
        tabIndex={-1}
        size="xs"
        variant="ghost"
        className="w-auto shrink-0 whitespace-nowrap"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent side="top" align="start">
        {modes.map((m) => (
          <SelectItem key={m.value} value={m.value} size="sm">
            {m.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
});

export type ModelSelectGroup = {
  provider: string;
  providerLabel: string;
  models: { value: string; label: string; disabled?: boolean }[];
  disabled?: boolean;
  disabledReason?: 'not-installed' | 'no-runner' | 'sandbox-unsupported';
  modelsProblem?: ProviderModelsProblem;
};

/** Leading slot keeps labels aligned whether or not a row shows a checkmark. */
function SelectLead({ active }: { active: boolean }) {
  return (
    <span className="flex w-3 shrink-0 items-center justify-center">
      {active && <Check className="icon-2xs" />}
    </span>
  );
}

const DISABLED_REASON_SUFFIX: Record<NonNullable<ModelSelectGroup['disabledReason']>, string> = {
  'no-runner': '— connect a runner',
  'not-installed': '— not installed on runner',
  'sandbox-unsupported': '— not available in sandboxes yet',
};

const MODELS_PROBLEM_SUFFIX: Record<ProviderModelsProblem, string> = {
  'signed-out': '— not signed in',
  'not-loaded': '— could not load models',
};

/** What the picker says beside the provider's name, if anything. */
function groupSuffix(group: ModelSelectGroup): string | null {
  if (group.disabledReason) return DISABLED_REASON_SUFFIX[group.disabledReason];
  return group.modelsProblem ? MODELS_PROBLEM_SUFFIX[group.modelsProblem] : null;
}

/** Groups whose provider can be installed/configured from the picker. */
function canConfigureProvider(group: ModelSelectGroup): boolean {
  return group.disabledReason !== 'no-runner' && group.disabledReason !== 'sandbox-unsupported';
}

type ModelOptionProps = {
  model: ModelSelectGroup['models'][number];
  provider: string;
  value: string;
  effort?: string;
  onChange: (v: string) => void;
  onEffortChange?: (v: string) => void;
};

function ModelEffortSubmenu({
  model: m,
  efforts,
  isSelected,
  effort,
  onChange,
  onEffortChange,
}: {
  model: ModelSelectGroup['models'][number];
  efforts: ReturnType<typeof getEffortLevels>;
  isSelected: boolean;
  effort?: string;
  onChange: (v: string) => void;
  onEffortChange: (v: string) => void;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger size="sm" data-testid={`prompt-model-option-${m.value}`}>
        <SelectLead active={isSelected} />
        <span className="truncate">{m.label}</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent
          size="sm"
          collisionPadding={8}
          className="max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto overscroll-contain"
        >
          {efforts.map((e) => (
            <DropdownMenuItem
              key={e.value}
              size="sm"
              data-testid={`prompt-effort-option-${m.value}-${e.value}`}
              onSelect={() => {
                onChange(m.value);
                onEffortChange(e.value);
              }}
            >
              <SelectLead active={isSelected && effort === e.value} />
              <Tooltip>
                <TooltipTrigger asChild>
                  <span>{e.label}</span>
                </TooltipTrigger>
                <TooltipContent>{e.description}</TooltipContent>
              </Tooltip>
            </DropdownMenuItem>
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  );
}

function ModelOption({
  model: m,
  provider,
  value,
  effort,
  onChange,
  onEffortChange,
}: ModelOptionProps) {
  const isSelected = m.value === value;
  const { model: mModel } = parseUnifiedModel(m.value);
  const efforts = m.disabled ? [] : getEffortLevels(mModel, provider);

  if (efforts.length > 0 && onEffortChange) {
    return (
      <ModelEffortSubmenu
        model={m}
        efforts={efforts}
        isSelected={isSelected}
        effort={effort}
        onChange={onChange}
        onEffortChange={onEffortChange}
      />
    );
  }

  return (
    <DropdownMenuItem
      size="sm"
      disabled={m.disabled}
      data-testid={`prompt-model-option-${m.value}`}
      onSelect={() => onChange(m.value)}
    >
      <SelectLead active={isSelected} />
      <span className="truncate">{m.label}</span>
    </DropdownMenuItem>
  );
}

function ModelGroupSection({
  group,
  onSetup,
  ...optionProps
}: Omit<ModelOptionProps, 'model' | 'provider'> & {
  group: ModelSelectGroup;
  onSetup: (group: ModelSelectGroup) => void;
}) {
  const suffix = groupSuffix(group);
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger
        size="sm"
        data-testid={`prompt-provider-option-${group.provider}`}
        disabled={group.disabled && !canConfigureProvider(group)}
      >
        <SelectLead active={group.models.some((model) => model.value === optionProps.value)} />
        <span>{group.providerLabel}</span>
        {suffix && <span className="text-muted-foreground ml-1 font-normal italic">{suffix}</span>}
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent
          size="sm"
          collisionPadding={8}
          className="max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-44 overflow-y-auto overscroll-contain"
        >
          {canConfigureProvider(group) && (
            <>
              <DropdownMenuItem size="sm" onSelect={() => onSetup(group)}>
                {group.disabledReason === 'not-installed'
                  ? 'Install / configure provider…'
                  : 'Configure provider…'}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          {group.models.map((m) => (
            <ModelOption
              key={m.value}
              model={group.disabled ? { ...m, disabled: true } : m}
              provider={group.provider}
              {...optionProps}
            />
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  );
}

const TRIGGER_CLASS =
  'text-foreground hover:bg-accent/50 flex h-7 w-auto shrink-0 cursor-pointer items-center gap-1 rounded-md py-1 text-xs whitespace-nowrap';

/**
 * The trigger is split in two: provider · model opens the cascading picker below,
 * and the effort label opens a menu of the selected model's effort levels only.
 *
 * Cascading provider → model → thinking-effort picker. Selecting a model that supports
 * reasoning effort opens a submenu of thinking modes; picking a mode sets the
 * model AND the effort in one action, and both are reflected in the trigger
 * copy (e.g. "Opus 4.8 · High"). Models without effort support are plain items.
 */
const DesktopModelSelect = memo(function DesktopModelSelect({
  value,
  effort,
  onChange,
  onEffortChange,
  groups,
  projectId,
}: {
  value: string;
  effort?: string;
  onChange: (v: string) => void;
  onEffortChange?: (v: string) => void;
  groups: ModelSelectGroup[];
  projectId?: string;
}) {
  const { t } = useTranslation();
  const [setupProvider, setSetupProvider] = useState<ModelSelectGroup | null>(null);
  const selectedGroup =
    groups.find((g) => g.models.some((m) => m.value === value)) ??
    groups.find((g) => g.provider === parseUnifiedModel(value).provider);
  const selected = selectedGroup?.models.find((m) => m.value === value);
  const { provider: selProvider, model: selModel } = parseUnifiedModel(value);
  const selEfforts = getEffortLevels(selModel, selProvider);
  const selEffortLabel = selEfforts.find((e) => e.value === effort)?.label;
  const showEffortSelect = Boolean(selEffortLabel && onEffortChange);

  return (
    <div className="flex shrink-0 items-center whitespace-nowrap">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="prompt-model-select"
            aria-label={t('prompt.mobileSelectors.model', 'Model')}
            className={cn(TRIGGER_CLASS, 'px-2', showEffortSelect && 'rounded-r-none pr-1')}
          >
            {/* The model alone: its provider is named in the menu's groups. */}
            <span className="max-w-48 truncate">{selected?.label ?? selModel}</span>
            {selEffortLabel && !showEffortSelect && (
              <span className="text-muted-foreground shrink-0">· {selEffortLabel}</span>
            )}
            {!showEffortSelect && <ChevronDown className="icon-xs shrink-0 opacity-50" />}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="top"
          align="start"
          collisionPadding={8}
          size="sm"
          className="max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-44 overflow-y-auto overscroll-contain"
        >
          {groups.map((group) => (
            <ModelGroupSection
              key={group.provider}
              group={group}
              value={value}
              effort={effort}
              onChange={onChange}
              onEffortChange={onEffortChange}
              onSetup={setSetupProvider}
            />
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {showEffortSelect && onEffortChange && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-testid="prompt-effort-select"
              aria-label={t('prompt.mobileSelectors.effort', 'Thinking effort')}
              className={cn(TRIGGER_CLASS, 'rounded-l-none pr-2 pl-0')}
            >
              <span className="text-muted-foreground shrink-0">· {selEffortLabel}</span>
              <ChevronDown className="icon-xs shrink-0 opacity-50" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" collisionPadding={8} size="sm">
            {selEfforts.map((e) => (
              <DropdownMenuItem
                key={e.value}
                size="sm"
                data-testid={`prompt-effort-select-option-${e.value}`}
                onSelect={() => onEffortChange(e.value)}
              >
                <SelectLead active={effort === e.value} />
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span>{e.label}</span>
                  </TooltipTrigger>
                  <TooltipContent>{e.description}</TooltipContent>
                </Tooltip>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {setupProvider && (
        <ProviderSetupDialog
          key={`${setupProvider.provider}:${projectId}`}
          provider={setupProvider.provider}
          label={setupProvider.providerLabel}
          projectId={projectId}
          onClose={() => setSetupProvider(null)}
        />
      )}
    </div>
  );
});

const DesktopTemplateSelect = memo(function DesktopTemplateSelect({
  value,
  onChange,
  templates,
}: {
  value: string | undefined;
  onChange: (v: string | undefined) => void;
  templates: AgentTemplate[];
}) {
  const userTemplates = templates.filter((t) => !t.id.startsWith('__builtin__') && !t.shared);
  const sharedTemplates = templates.filter((t) => !t.id.startsWith('__builtin__') && t.shared);
  const builtinTemplates = templates.filter((t) => t.id.startsWith('__builtin__'));

  const renderItem = (tpl: AgentTemplate) => (
    <SelectItem key={tpl.id} value={tpl.id} size="sm">
      <span className="flex items-center gap-1.5">
        {tpl.color && (
          <span
            className="inline-block size-2 shrink-0 rounded-full bg-[color:var(--agent-template-color)]"
            style={{ '--agent-template-color': tpl.color }}
          />
        )}
        <span className="truncate">{tpl.name}</span>
        {tpl.model && (
          <span className="bg-muted text-muted-foreground text-3xs shrink-0 rounded px-1 py-0.5">
            {tpl.model}
          </span>
        )}
      </span>
      {tpl.description && (
        <span className="text-muted-foreground text-2xs block truncate pl-3.5">
          {tpl.description}
        </span>
      )}
    </SelectItem>
  );

  return (
    <Select
      value={value ?? '__none__'}
      onValueChange={(v) => onChange(v === '__none__' ? undefined : v)}
    >
      <SelectTrigger
        data-testid="prompt-template-select"
        tabIndex={-1}
        size="xs"
        variant="ghost"
        className="w-auto shrink-0 whitespace-nowrap"
      >
        <span className="flex items-center gap-1">
          <Bot className="icon-xs shrink-0" />
          <SelectValue placeholder="Template" />
        </span>
      </SelectTrigger>
      <SelectContent side="top" align="start">
        <SelectItem value="__none__" size="sm">
          No template
        </SelectItem>
        {userTemplates.length > 0 && (
          <SelectGroup>
            <SelectSeparator />
            <SelectLabel size="2xs">My Templates</SelectLabel>
            {userTemplates.map(renderItem)}
          </SelectGroup>
        )}
        {sharedTemplates.length > 0 && (
          <SelectGroup>
            <SelectSeparator />
            <SelectLabel size="2xs">Shared</SelectLabel>
            {sharedTemplates.map(renderItem)}
          </SelectGroup>
        )}
        {builtinTemplates.length > 0 && (
          <SelectGroup>
            <SelectSeparator />
            <SelectLabel size="2xs">Built-in</SelectLabel>
            {builtinTemplates.map(renderItem)}
          </SelectGroup>
        )}
      </SelectContent>
    </Select>
  );
});

export const ModeSelect = memo(function ModeSelect(
  props: ComponentProps<typeof DesktopModeSelect>,
) {
  const isMobile = useIsMobile();
  return isMobile ? <MobileModeSelect {...props} /> : <DesktopModeSelect {...props} />;
});
export const ModelSelect = memo(function ModelSelect(
  props: ComponentProps<typeof DesktopModelSelect>,
) {
  const isMobile = useIsMobile();
  return isMobile ? <MobileModelSelect {...props} /> : <DesktopModelSelect {...props} />;
});
export const TemplateSelect = memo(function TemplateSelect(
  props: ComponentProps<typeof DesktopTemplateSelect>,
) {
  const isMobile = useIsMobile();
  return isMobile ? <MobileTemplateSelect {...props} /> : <DesktopTemplateSelect {...props} />;
});
