// The languages that the app has, in the order in which it lists them. Tests hold every part of the app to this
// list, so that no language comes or goes unseen.

/** The made-up language, which no file holds. */
export const MADE_UP = 'en-XA';
export const LANGUAGES = ['en', MADE_UP] as const;
