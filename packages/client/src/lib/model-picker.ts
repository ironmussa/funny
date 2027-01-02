import { EFFORT_LEVELS, type EffortConfig } from '@funny/shared/effort-levels';
import { AUTO_MODEL } from '@funny/shared/models';

import { getEffortLevels, parseUnifiedModel, type ModelSelectGroup } from '@/lib/providers';

/**
 * The prompt's model picker as both layouts (desktop menu, mobile drawer) show
 * it: provider → model → effort. Some providers have no effort setting and list
 * one model per level instead (Antigravity: "Gemini Neon (High)", id
 * `gemini-4-neon-high`). Those are folded here into one model with its efforts,
 * so they are picked like any other. Only the picker knows: what is stored and
 * sent stays the provider's own model id.
 */

type ListedModel = ModelSelectGroup['models'][number];

export interface PickerModel extends ListedModel {
  /** The efforts it can be picked with; none when it is picked as it is. */
  efforts: EffortConfig[];
  /** The model id each effort stands for, when the provider lists one per effort. */
  modelByEffort?: ReadonlyMap<string, string>;
}

export interface PickerGroup extends Omit<ModelSelectGroup, 'models'> {
  models: PickerModel[];
}

/** Groups whose provider can be installed or configured from the picker. */
export function canConfigureProvider({ provider, disabledReason }: PickerGroup): boolean {
  if (provider === AUTO_MODEL) return false;
  return disabledReason !== 'no-runner' && disabledReason !== 'sandbox-unsupported';
}

export interface ModelPickerInput {
  value: string;
  effort?: string;
  groups: ModelSelectGroup[];
  onChange: (value: string) => void;
  onEffortChange?: (effort: string) => void;
}

export interface ModelPicker {
  groups: PickerGroup[];
  /** The picked model: the folded one when the value is one of its levels. */
  value: string;
  /** The picked model's provider, by its name. */
  providerLabel: string;
  label: string;
  effort?: string;
  effortLabel?: string;
  /** The efforts offered for the picked model. */
  efforts: EffortConfig[];
  pick: (model: PickerModel, effort?: string) => void;
  pickEffort: (effort: string) => void;
}

interface Variant {
  family: string;
  label: string;
  effort: string;
}

/** The model and effort a listed model stands for: both its id and its label must say it. */
function variantOf(model: ListedModel): Variant | null {
  const id = /^(.+)-([a-z]+)$/.exec(model.value);
  const label = /^(.+) \(([^()]+)\)$/.exec(model.label);
  if (!id || !label) return null;
  const [, family = '', effort = ''] = id;
  if (label[2]?.toLowerCase() !== effort) return null;
  if (!EFFORT_LEVELS.some((level) => level.value === effort)) return null;
  return { family, label: label[1] ?? '', effort };
}

/** One model for the levels listed of it, in the place of the first one. */
function foldLevels(family: string, label: string, levels: Map<string, ListedModel>): PickerModel {
  return {
    value: family,
    label,
    disabled: Array.from(levels.values()).every((model) => model.disabled),
    // The shared descriptions speak of other providers' models.
    efforts: EFFORT_LEVELS.filter((level) => levels.has(level.value)).map((level) => ({
      ...level,
      description: '',
    })),
    modelByEffort: new Map(Array.from(levels, ([effort, model]) => [effort, model.value])),
  };
}

function pickerModels(
  { provider, models }: ModelSelectGroup,
  hasEffortSetting: boolean,
): PickerModel[] {
  const families = new Map<string, Map<string, ListedModel>>();
  for (const model of models) {
    const variant = variantOf(model);
    if (!variant) continue;
    const levels = families.get(variant.family) ?? new Map<string, ListedModel>();
    families.set(variant.family, levels.set(variant.effort, model));
  }

  const listed = new Set(models.map((model) => model.value));
  const placed = new Set<string>();
  return models.flatMap((model): PickerModel[] => {
    const variant = variantOf(model);
    const levels = variant && families.get(variant.family);
    // A single level is not a choice, and a family that is itself a model keeps its own row.
    if (variant && levels && levels.size > 1 && !listed.has(variant.family)) {
      if (placed.has(variant.family)) return [];
      placed.add(variant.family);
      return [foldLevels(variant.family, variant.label, levels)];
    }
    const offersEffort = hasEffortSetting && !model.disabled;
    const efforts = offersEffort
      ? getEffortLevels(parseUnifiedModel(model.value).model, provider)
      : [];
    return [{ ...model, efforts }];
  });
}

/** The effort of `model` that `value` stands for, when its levels are models. */
function effortOfLevel(model: PickerModel, value: string): string | undefined {
  return Array.from(model.modelByEffort ?? []).find(([, id]) => id === value)?.[0];
}

export function modelPicker(input: ModelPickerInput): ModelPicker {
  const { value, onChange, onEffortChange } = input;
  const groups = input.groups.map((group): PickerGroup => ({
    ...group,
    models: pickerModels(group, !!onEffortChange),
  }));
  const all = groups.flatMap((group) => group.models);
  const pick = (model: PickerModel, effort?: string) => {
    onChange((effort && model.modelByEffort?.get(effort)) || model.value);
    if (effort && !model.modelByEffort) onEffortChange?.(effort);
  };

  const { provider, model } = parseUnifiedModel(value);
  // By the model first: the automatic one is in a group of its own.
  const picked =
    groups.find((group) => group.models.some((listed) => listed.value === value)) ??
    groups.find((group) => group.provider === provider);
  const providerLabel = picked?.providerLabel ?? provider;

  const folded = all.find((model) => effortOfLevel(model, value) !== undefined);
  if (folded) {
    const effort = effortOfLevel(folded, value);
    return {
      groups,
      value: folded.value,
      providerLabel,
      label: folded.label,
      effort,
      effortLabel: folded.efforts.find((level) => level.value === effort)?.label,
      efforts: folded.efforts,
      pick,
      pickEffort: (next) => pick(folded, next),
    };
  }

  // The value may not be listed (its provider's models are still loading).
  const levels = getEffortLevels(model, provider);
  return {
    groups,
    value,
    providerLabel,
    label: all.find((listed) => listed.value === value)?.label ?? model,
    effort: input.effort,
    effortLabel: levels.find((level) => level.value === input.effort)?.label,
    efforts: onEffortChange ? levels : [],
    pick,
    pickEffort: (next) => onEffortChange?.(next),
  };
}
