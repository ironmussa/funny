export type ViewState =
  | 'checking'
  | 'connect'
  | 'error'
  | 'device-flow'
  | 'repos'
  | 'url'
  | 'clone-config'
  | 'cloning';

/** The views that name the repository to clone. */
export type PickerView = 'repos' | 'url';

/** i18n key of the clone form's Back button, by the view it returns to. */
export const PICKER_BACK_LABEL: Record<PickerView, string> = {
  repos: 'github.repos.title',
  url: 'common.back',
};

interface StartViews {
  /** Where the form's Back goes. */
  picker: PickerView;
  view: ViewState;
}

/**
 * The view to open once the GitHub connection is known. A retried clone goes
 * straight to its filled form, connected or not: a public repository needs no
 * GitHub connection.
 */
export function startViews(connected: boolean, retrying: boolean): StartViews {
  if (connected) return { picker: 'repos', view: retrying ? 'clone-config' : 'repos' };
  return { picker: 'url', view: retrying ? 'clone-config' : 'connect' };
}

/** A late connection answer must not take the user off a view they opened meanwhile. */
export function viewAfterCheck(current: ViewState, next: ViewState): ViewState {
  return ['checking', 'connect', 'error'].includes(current) ? next : current;
}
