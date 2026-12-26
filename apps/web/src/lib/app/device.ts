// What kind of phone the app runs on, where the browser offers no other way to know what it can do.

/** Says whether this is an iPhone or an iPad. An iPad calls itself a Mac, but no Mac can be touched. */
export const isApplePhone = ({
  userAgent,
  maxTouchPoints,
}: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> = navigator): boolean =>
  /\b(?:iPhone|iPad|iPod)\b/.test(userAgent) ||
  (/\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1);

/** The name of a kind of device, for a list of a person's own; null when the browser does not say. */
export function deviceName({
  userAgent,
  maxTouchPoints,
}: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> = navigator): string | null {
  // An iPad calls itself a Mac.
  if (/\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1) return 'iPad';
  // Android comes before Linux, and an iPhone also names the Mac.
  const found = /\b(?:iPhone|iPad|Android|Windows|CrOS|Macintosh)\b/.exec(userAgent)?.[0] ?? null;
  // i18n-lint words: the makers call them so in every language
  return found === 'Macintosh' ? 'Mac' : found === 'CrOS' ? 'Chromebook' : found;
}

/** Says whether the app was opened from the Home Screen, and not in a tab of the browser. */
export const isInstalled = (): boolean =>
  (navigator as { standalone?: boolean }).standalone === true ||
  matchMedia('(display-mode: standalone)').matches;
