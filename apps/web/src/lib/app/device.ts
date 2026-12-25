// What kind of phone the app runs on, where the browser offers no other way to know what it can do.

/** What a browser says of the phone and of itself. */
type Device = Pick<Navigator, 'userAgent' | 'maxTouchPoints'>;

/** Says whether this is an iPhone or an iPad. An iPad calls itself a Mac, but no Mac can be touched. */
export const isApplePhone = ({ userAgent, maxTouchPoints }: Device = navigator): boolean =>
  /\b(?:iPhone|iPad|iPod)\b/.test(userAgent) ||
  (/\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1);

/**
 * Says whether a sign-out here also signs out the app on the Home Screen, or the one in Safari: on an iPhone the
 * two have one cookie. Other browsers there have their own, and say who they are. One that does not is taken
 * for Safari: a warning too many costs nothing, and one that is missing costs somebody their changes.
 */
export const sharesSignIn = (device: Device = navigator): boolean =>
  isApplePhone(device) && !/\b(?:CriOS|FxiOS|EdgiOS)\//.test(device.userAgent);

/** Says whether the app was opened from the Home Screen, and not in a tab of the browser. */
export const isInstalled = (): boolean =>
  (navigator as { standalone?: boolean }).standalone === true ||
  matchMedia('(display-mode: standalone)').matches;
