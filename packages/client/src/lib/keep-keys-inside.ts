/**
 * An `onKeyDown` for a control inside a clickable row or card: its keys do not
 * activate what is around it. Escape goes on, since a dialog, popover or menu
 * listens for it on the document: stopping it leaves the popup open while the
 * control has the focus. Use it instead of a bare `stopPropagation`.
 */
export function keepKeysInside(event: { key: string; stopPropagation: () => void }): void {
  if (event.key !== 'Escape') event.stopPropagation();
}
