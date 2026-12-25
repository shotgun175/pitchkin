// What kind of phone the app runs on, where the browser offers no other way to know what it can do.

/** Says whether this is an iPhone or an iPad. An iPad calls itself a Mac, but no Mac can be touched. */
export const isApplePhone = ({
  userAgent,
  maxTouchPoints,
}: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> = navigator): boolean =>
  /\b(?:iPhone|iPad|iPod)\b/.test(userAgent) ||
  (/\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1);

/** Says whether the app was opened from the Home Screen, and not in a tab of the browser. */
export const isInstalled = (): boolean =>
  (navigator as { standalone?: boolean }).standalone === true ||
  matchMedia('(display-mode: standalone)').matches;
