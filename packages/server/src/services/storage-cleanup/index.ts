/** Storage cleanup (openspec `storage-cleanup`): policy, scheduled and manual runs. */
export { onPolicyChanged, runNow, startStorageCleanup, stopStorageCleanup } from './scheduler.js';
export {
  getLastReport,
  getPolicy,
  getProjectOverride,
  savePolicy,
  saveProjectOverride,
} from './store.js';
