/**
 * Single source of truth for interactive control sizing.
 *
 * Buttons, inputs and selects all read their height / horizontal padding /
 * text size from this scale, so `size="sm"` (or any other name) renders the
 * SAME height across every form control. Before this existed each primitive
 * defined its own height map and the names disagreed (a `Button size="sm"` was
 * 36px while a `Select size="sm"` was 32px), which is why rows of mixed
 * controls never lined up.
 *
 * A control has one of two heights, by where it is (packages/client/CLAUDE.md, "Control heights"):
 * `sm` (32px, the default) in a form, a settings page or a dialog, and `xs`
 * (28px) in a toolbar, a panel or edited in place inside a row. `md` and `lg`
 * are for touch targets and hero CTAs, not for desktop controls.
 *
 * ── Scale ──────────────────────────────────────────────────────────────
 *   xs → h-7  (28px) · toolbars, panels, search and filter fields, a field inside a row
 *   sm → h-8  (32px) · DEFAULT — forms, settings, dialogs
 *   md → h-9  (36px) · comfortable / touch
 *   lg → h-10 (40px) · hero / primary CTA
 * ──────────────────────────────────────────────────────────────────────── */

/** Field-like controls (input / select trigger / text button): height + padding-x + text. */
export const FIELD_SIZE = {
  xs: 'h-7 px-2 text-xs',
  sm: 'h-8 px-3 text-sm',
  md: 'h-9 px-3 text-sm',
  lg: 'h-10 px-4 text-base',
} as const;

/** Square icon buttons — width === height, no horizontal padding. */
export const ICON_SIZE = {
  xs: 'size-7',
  sm: 'size-8',
  md: 'size-9',
  lg: 'size-10',
} as const;

/**
 * Icon glyph size paired to each control size (matches the `icon-*` utilities in globals.css).
 *
 * A `Spinner` inside the control gets the same size as its other icons, so a
 * button keeps one glyph size when its icon is swapped for a spinner while it
 * loads (the dictation and send buttons). The spinner's own box is sized, not
 * only its svg: a spinner whose svg is larger than the box it turns in rotates
 * around the box's center, not the glyph's, and wobbles.
 */
export const CONTROL_ICON = {
  xs: '[&_svg]:size-3 [&_[data-slot=spinner]]:size-3',
  sm: '[&_svg]:size-3.5 [&_[data-slot=spinner]]:size-3.5',
  md: '[&_svg]:size-4 [&_[data-slot=spinner]]:size-4',
  lg: '[&_svg]:size-4 [&_[data-slot=spinner]]:size-4',
} as const;

export type ControlSize = keyof typeof FIELD_SIZE;
