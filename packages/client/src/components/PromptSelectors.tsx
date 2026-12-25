import type { EffortConfig } from '@funny/shared/effort-levels';
import { Check, ChevronDown } from 'lucide-react';
import { memo, useMemo, useState, type ComponentProps } from 'react';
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
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useIsMobile } from '@/hooks/use-mobile';
import {
  modelPicker,
  type ModelPicker,
  type ModelPickerInput,
  type PickerGroup,
  type PickerModel,
} from '@/lib/model-picker';
import type { ProviderModelsProblem } from '@/lib/providers';
import { cn } from '@/lib/utils';

import { MobileModeSelect, MobileModelSelect } from './MobilePromptSelectors';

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
function groupSuffix(group: PickerGroup): string | null {
  if (group.disabledReason) return DISABLED_REASON_SUFFIX[group.disabledReason];
  return group.modelsProblem ? MODELS_PROBLEM_SUFFIX[group.modelsProblem] : null;
}

/** Groups whose provider can be installed/configured from the picker. */
function canConfigureProvider(group: PickerGroup): boolean {
  return group.disabledReason !== 'no-runner' && group.disabledReason !== 'sandbox-unsupported';
}

/** An effort's name, with what it means on hover when there is something to say. */
function EffortName({ effort }: { effort: EffortConfig }) {
  if (!effort.description) return <span>{effort.label}</span>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span>{effort.label}</span>
      </TooltipTrigger>
      <TooltipContent>{effort.description}</TooltipContent>
    </Tooltip>
  );
}

type PickerSelection = Pick<ModelPicker, 'value' | 'effort' | 'pick'>;

function ModelEffortSubmenu({
  model: m,
  value,
  effort,
  pick,
}: PickerSelection & { model: PickerModel }) {
  const isSelected = m.value === value;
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
          {m.efforts.map((e) => (
            <DropdownMenuItem
              key={e.value}
              size="sm"
              data-testid={`prompt-effort-option-${m.value}-${e.value}`}
              onSelect={() => pick(m, e.value)}
            >
              <SelectLead active={isSelected && effort === e.value} />
              <EffortName effort={e} />
            </DropdownMenuItem>
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  );
}

function ModelOption({ model: m, ...selection }: PickerSelection & { model: PickerModel }) {
  if (m.efforts.length > 0 && !m.disabled) return <ModelEffortSubmenu model={m} {...selection} />;
  return (
    <DropdownMenuItem
      size="sm"
      disabled={m.disabled}
      data-testid={`prompt-model-option-${m.value}`}
      onSelect={() => selection.pick(m)}
    >
      <SelectLead active={m.value === selection.value} />
      <span className="truncate">{m.label}</span>
    </DropdownMenuItem>
  );
}

function ModelGroupSection({
  group,
  onSetup,
  ...optionProps
}: PickerSelection & {
  group: PickerGroup;
  onSetup: (group: PickerGroup) => void;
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
  picker,
  projectId,
}: {
  picker: ModelPicker;
  projectId?: string;
}) {
  const { t } = useTranslation();
  const [setupProvider, setSetupProvider] = useState<PickerGroup | null>(null);
  const { effortLabel } = picker;
  const showEffortSelect = Boolean(effortLabel) && picker.efforts.length > 0;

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
            <span className="text-muted-foreground shrink-0">{picker.providerLabel} ·</span>
            <span className="max-w-48 truncate">{picker.label}</span>
            {effortLabel && !showEffortSelect && (
              <span className="text-muted-foreground shrink-0">· {effortLabel}</span>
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
          {picker.groups.map((group) => (
            <ModelGroupSection
              key={group.provider}
              group={group}
              value={picker.value}
              effort={picker.effort}
              pick={picker.pick}
              onSetup={setSetupProvider}
            />
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {showEffortSelect && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-testid="prompt-effort-select"
              aria-label={t('prompt.mobileSelectors.effort', 'Thinking effort')}
              className={cn(TRIGGER_CLASS, 'rounded-l-none pr-2 pl-0')}
            >
              <span className="text-muted-foreground shrink-0">· {effortLabel}</span>
              <ChevronDown className="icon-xs shrink-0 opacity-50" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" collisionPadding={8} size="sm">
            {picker.efforts.map((e) => (
              <DropdownMenuItem
                key={e.value}
                size="sm"
                data-testid={`prompt-effort-select-option-${e.value}`}
                onSelect={() => picker.pickEffort(e.value)}
              >
                <SelectLead active={picker.effort === e.value} />
                <EffortName effort={e} />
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

export const ModeSelect = memo(function ModeSelect(
  props: ComponentProps<typeof DesktopModeSelect>,
) {
  const isMobile = useIsMobile();
  return isMobile ? <MobileModeSelect {...props} /> : <DesktopModeSelect {...props} />;
});
export const ModelSelect = memo(function ModelSelect({
  value,
  effort,
  groups,
  onChange,
  onEffortChange,
  projectId,
}: ModelPickerInput & { projectId?: string }) {
  const isMobile = useIsMobile();
  const picker = useMemo(
    () => modelPicker({ value, effort, groups, onChange, onEffortChange }),
    [value, effort, groups, onChange, onEffortChange],
  );
  const Layout = isMobile ? MobileModelSelect : DesktopModelSelect;
  return <Layout picker={picker} projectId={projectId} />;
});
