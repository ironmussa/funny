/**
 * The public entry of the factory's `definition` module (openspec
 * factory-definition-and-measurement, D2 & D8): pure parsing and settings
 * precedence resolution for `.funny/factory.yaml`. No database access.
 */
export { parseFactoryDefinitionYaml } from './parse-definition.js';
export {
  FACTORY_SETTING_DEFAULTS,
  parseOverriddenFields,
  resolveFactorySettings,
  type DefinableFactorySettings,
} from './resolve-settings.js';
