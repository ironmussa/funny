/**
 * The public entry of the factory's `notices` module (openspec
 * factory-change-events, D1): the only file code outside the module imports.
 */
export {
  type FactoryChangeKind,
  type FactoryChangeNotice,
  clearFactoryChangeListeners,
  noticeFactoryChange,
  onFactoryChange,
} from './factory-change-notices.js';
