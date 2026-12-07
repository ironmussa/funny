import type { PluginCreator } from 'postcss';

/** One selector with its `:is(<group> *)` moved in front, or unchanged. */
export function rewriteGroupSelector(selector: string): string;

declare const groupSelectors: PluginCreator<void>;
export default groupSelectors;
