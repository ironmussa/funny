import type { TFunction } from 'i18next';
import {
  FilePen,
  ListChecks,
  MessageCircleQuestion,
  ShieldCheck,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';

import type { PromptOptionSection } from './PromptOptionsMenu';

/** One icon per permission mode. */
const MODE_ICONS = new Map<string, LucideIcon>([
  ['ask', MessageCircleQuestion],
  ['plan', ListChecks],
  ['auto', Sparkles],
  ['autoEdit', FilePen],
  ['confirmEdit', ShieldCheck],
]);

/** The agent's permission mode as a section of the prompt's "+" menu. */
export function permissionModeSection(
  t: TFunction,
  mode: {
    value: string;
    onChange: (value: string) => void;
    modes: { value: string; label: string }[];
  },
): PromptOptionSection {
  return {
    id: 'mode',
    testId: 'prompt-mode-select',
    title: t('prompt.mobileSelectors.mode', 'Mode'),
    icon: MODE_ICONS.get(mode.value) ?? ShieldCheck,
    value: mode.value,
    options: mode.modes.map((option) => ({
      value: option.value,
      label: option.label,
      icon: MODE_ICONS.get(option.value),
      testId: `prompt-mode-option-${option.value}`,
    })),
    onChange: mode.onChange,
  };
}
