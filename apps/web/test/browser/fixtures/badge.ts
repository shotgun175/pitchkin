/**
 * Has the browser clear the badge of the app in a way of the test. That is the first step of a wipe, so a test
 * that holds it has a page that stands still before the others hear of anything.
 *
 * @returns What takes it back.
 */
export function fakeBadge(clear: () => Promise<void>): () => void {
  Object.defineProperty(navigator, 'clearAppBadge', { value: clear, configurable: true });
  return () => void Reflect.deleteProperty(navigator, 'clearAppBadge');
}
