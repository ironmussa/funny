import { Paperclip, Plus, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useIsMobile } from '@/hooks/use-mobile';
import { useTooltipMenu } from '@/hooks/use-tooltip-menu';

import { PromptSelectionDrawer, PromptSelectionOption } from '../PromptSelectionDrawer';

export interface PromptOptionChoice {
  value: string;
  label: string;
  icon?: LucideIcon;
  testId?: string;
}

/** One setting of the menu (the profile, the mode): its choices and the chosen one. */
export interface PromptOptionSection {
  id: string;
  testId: string;
  title: string;
  icon: LucideIcon;
  value: string;
  options: PromptOptionChoice[];
  disabled?: boolean;
  onChange: (value: string) => void;
}

interface Props {
  sections: PromptOptionSection[];
  onAttach: () => void;
  attachDisabled: boolean;
}

function chosenLabel(section: PromptOptionSection): string {
  return section.options.find((option) => option.value === section.value)?.label ?? section.value;
}

/**
 * The prompt's "+" button: attach a file, and the settings that rarely change between
 * messages (profile, mode). A menu with a submenu per setting on desktop, one bottom
 * drawer with a section per setting on mobile.
 */
export function PromptOptionsMenu(props: Props) {
  const isMobile = useIsMobile();
  return isMobile ? <MobileOptions {...props} /> : <DesktopOptions {...props} />;
}

function DesktopOptions({ sections, onAttach, attachDisabled }: Props) {
  const { t } = useTranslation();
  const menu = useTooltipMenu();
  const label = t('prompt.mobileSelectors.options', 'Options');
  return (
    <DropdownMenu {...menu.menuProps}>
      <Tooltip {...menu.tooltipProps}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              data-testid="prompt-options"
              variant="muted"
              size="icon-sm"
              tabIndex={-1}
              aria-label={label}
            >
              <Plus className="icon-base" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="top" align="end" size="sm" {...menu.contentProps}>
        <DropdownMenuItem
          data-testid="prompt-attach"
          size="sm"
          disabled={attachDisabled}
          onClick={onAttach}
        >
          <Paperclip className="icon-sm" />
          {t('prompt.attach')}
        </DropdownMenuItem>
        {sections.length > 0 && <DropdownMenuSeparator />}
        {sections.map((section) => (
          <DropdownMenuSub key={section.id}>
            <DropdownMenuSubTrigger
              data-testid={section.testId}
              size="sm"
              disabled={section.disabled}
            >
              <section.icon className="icon-sm" />
              <span>{section.title}</span>
              <span className="text-muted-foreground ml-auto truncate pl-4">
                {chosenLabel(section)}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent size="sm">
              <DropdownMenuRadioGroup value={section.value} onValueChange={section.onChange}>
                {section.options.map((option) => (
                  <DropdownMenuRadioItem
                    key={option.value}
                    value={option.value}
                    size="sm"
                    closeOnClick
                    data-testid={option.testId}
                  >
                    {option.icon && <option.icon className="icon-sm" />}
                    {option.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MobileOptions({ sections, onAttach, attachDisabled }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const label = t('prompt.mobileSelectors.options', 'Options');
  return (
    <PromptSelectionDrawer
      title={label}
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button data-testid="prompt-options" variant="muted" size="icon-sm" aria-label={label}>
          <Plus className="icon-base" />
        </Button>
      }
    >
      <div className="min-h-0 overflow-y-auto overscroll-contain p-2">
        <PromptSelectionOption
          data-testid="prompt-attach"
          disabled={attachDisabled}
          onClick={() => {
            setOpen(false);
            onAttach();
          }}
        >
          <span className="flex items-center gap-3">
            <Paperclip className="size-5 shrink-0" />
            {t('prompt.attach')}
          </span>
        </PromptSelectionOption>
        {sections.map((section) => (
          <section key={section.id} aria-label={section.title} data-testid={section.testId}>
            <h3 className="text-muted-foreground px-4 pt-3 pb-1 text-sm font-semibold">
              {section.title}
            </h3>
            {section.options.map((option) => (
              <PromptSelectionOption
                key={option.value}
                selected={option.value === section.value}
                disabled={section.disabled}
                data-testid={option.testId}
                onClick={() => {
                  setOpen(false);
                  section.onChange(option.value);
                }}
              >
                <span className="flex items-center gap-3">
                  {option.icon && <option.icon className="size-5 shrink-0" />}
                  {option.label}
                </span>
              </PromptSelectionOption>
            ))}
          </section>
        ))}
      </div>
    </PromptSelectionDrawer>
  );
}
