/**
 * Moves the focus to what was tapped. A tap in Safari does not, and then a sheet that closes would not know
 * where to give the focus back to. A press of the keyboard, or Enter in a field, leaves the focus where it is.
 */
export function takeFocus(event: MouseEvent & { currentTarget: HTMLElement }): void {
  if (event.detail > 0) event.currentTarget.focus({ preventScroll: true });
}
