// What kind of phone the app runs on, where the browser offers no other way to know what it can do.

/** What a browser says of the phone and of itself. */
type Device = Pick<Navigator, 'userAgent' | 'maxTouchPoints'>;

/** Says whether this is an iPhone or an iPad. An iPad calls itself a Mac, but no Mac can be touched. */
export const isApplePhone = ({ userAgent, maxTouchPoints }: Device = navigator): boolean =>
  /\b(?:iPhone|iPad|iPod)\b/.test(userAgent) ||
  (/\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1);

/** The name of a kind of device, for a list of a person's own; null when the browser does not say. */
export function deviceName({ userAgent, maxTouchPoints }: Device = navigator): string | null {
  // An iPad calls itself a Mac.
  if (/\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1) return 'iPad';
  // Android comes before Linux, and an iPhone also names the Mac.
  const found = /\b(?:iPhone|iPad|Android|Windows|CrOS|Macintosh)\b/.exec(userAgent)?.[0] ?? null;
  // i18n-lint words: the makers call them so in every language
  return found === 'Macintosh' ? 'Mac' : found === 'CrOS' ? 'Chromebook' : found;
}

/**
 * Says whether a sign-out here may also sign out the app on the Home Screen, or the one in Safari: on an iPhone
 * the first may have begun with a copy of the cookie of the second. Other browsers there have their own, and say who they are. One that does not is taken
 * for Safari: a warning too many costs nothing, and one that is missing costs somebody their changes.
 */
export const sharesSignIn = (device: Device = navigator): boolean =>
  isApplePhone(device) && !/\b(?:CriOS|FxiOS|EdgiOS)\//.test(device.userAgent);

/** Says whether the app was opened from the Home Screen, and not in a tab of the browser. */
export const isInstalled = (): boolean =>
  (navigator as { standalone?: boolean }).standalone === true ||
  matchMedia('(display-mode: standalone)').matches;
