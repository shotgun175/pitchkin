// How the app gets to the Home Screen: an iPhone leaves it to the person, and Android has a question of its own.
import { isApplePhone, isInstalled } from './device';

/** What a person has to be shown to get the app to the Home Screen; nothing when it is there, or on a desk. */
export type InstallHint = 'none' | 'ios' | 'android';

/** The event with which a browser offers to install the app. The types of the browser do not have it. */
type InstallEvent = Event & { prompt: () => Promise<unknown> };

/** The offer of the browser, which can be taken once. */
let offer: InstallEvent | null = null;

/** Keeps the browser's offer for the moment when somebody wants it, until the function that it gives is called. */
export function watchInstall(): () => void {
  const over = new AbortController();
  addEventListener(
    'beforeinstallprompt',
    (event) => {
      // Else Chrome shows a line of its own, at a time that nobody chose.
      event.preventDefault();
      offer = event as InstallEvent;
    },
    { signal: over.signal },
  );
  addEventListener('appinstalled', () => (offer = null), { signal: over.signal });
  return () => {
    over.abort();
    offer = null;
  };
}

/** Says how the app gets to the Home Screen of this phone. */
export function installHint(
  device: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> = navigator,
): InstallHint {
  if (isInstalled()) return 'none';
  if (isApplePhone(device)) return 'ios';
  return /\bAndroid\b/.test(device.userAgent) ? 'android' : 'none';
}

/** Says whether the browser would ask the person now. */
export const canPromptInstall = (): boolean => offer !== null;

/** Has the browser ask the person whether to install the app, if it offered to. It has to come from a tap. */
export async function promptInstall(): Promise<void> {
  const event = offer;
  offer = null;
  await event?.prompt();
}
