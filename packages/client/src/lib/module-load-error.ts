/**
 * The messages browsers (and Vite's preload helper) give a dynamic import whose
 * file could not be downloaded: a deploy, or a dev server that rebuilt its
 * dependencies, replaced the file this page still names.
 */
const MODULE_LOAD_FAILED =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Loading chunk [\w-]+ failed|Unable to preload CSS/i;

/** Whether an error message says part of the app could not be downloaded. Only a page reload recovers. */
export function isModuleLoadFailure(message: string | null | undefined): boolean {
  return !!message && MODULE_LOAD_FAILED.test(message);
}
