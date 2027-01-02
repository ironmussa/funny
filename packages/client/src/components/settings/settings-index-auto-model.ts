/**
 * The automatic model part of the settings index (`settings-index.ts`, openspec
 * `settings-filter`): Preferences › Models' model of each level
 * (`AutoModelSettings`). `scripts/fitness/check-settings-index.ts` reads this
 * file too.
 */
import type { SettingsIndexEntry } from './settings-index';

const KEYWORDS = ['auto', 'automatic model', 'router', 'modelo automático', 'level', 'nivel'];

export const AUTO_MODEL_ENTRIES = [
  {
    id: 'models.auto-model',
    scope: 'preferences',
    page: 'models',
    kind: 'section',
    title: 'settings.autoModel',
    description: 'settings.autoModelDesc',
    keywords: KEYWORDS,
  },
  {
    id: 'models.auto-model-light',
    scope: 'preferences',
    page: 'models',
    kind: 'row',
    title: 'settings.autoModelLight',
    description: 'settings.autoModelLightDesc',
    keywords: [...KEYWORDS, 'cheap', 'barato'],
  },
  {
    id: 'models.auto-model-mid',
    scope: 'preferences',
    page: 'models',
    kind: 'row',
    title: 'settings.autoModelMid',
    description: 'settings.autoModelMidDesc',
    keywords: KEYWORDS,
  },
  {
    id: 'models.auto-model-frontier',
    scope: 'preferences',
    page: 'models',
    kind: 'row',
    title: 'settings.autoModelFrontier',
    description: 'settings.autoModelFrontierDesc',
    keywords: [...KEYWORDS, 'strongest', 'potente'],
  },
] as const satisfies readonly SettingsIndexEntry[];
