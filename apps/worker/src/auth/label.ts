import type { Ctx } from '../route';

/** Browsers by what their user agent has, the ones that also name another browser first. */
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\bOPR\//, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(?:FxiOS|Firefox)\//, 'Firefox'],
  [/\b(?:CriOS|Chrome)\//, 'Chrome'],
  // The app on an iPhone's Home Screen names no browser at all, and it is Safari.
  [/\b(?:iPhone|iPad|Macintosh)\b.*AppleWebKit\//, 'Safari'],
];

/** Systems by what their user agent has; an Android one names Linux too. */
const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/\biPhone\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bAndroid\b/, 'Android'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bWindows\b/, 'Windows'],
  [/\bMacintosh\b/, 'Mac'],
  [/\bLinux\b/, 'Linux'],
];

/** The characters of the header that are read: a real one is shorter, and patterns slow down on a long one. */
const MAX_AGENT = 512;

/** Names a device by the family of its browser and system, and by nothing else of the header. */
export function deviceLabel(userAgent: string | null): string {
  const agent = (userAgent ?? '').slice(0, MAX_AGENT);
  const find = (families: typeof BROWSERS): string | undefined =>
    families.find(([pattern]) => pattern.test(agent))?.[1];
  const browser = find(BROWSERS) ?? 'Browser';
  const system = find(SYSTEMS);
  return system === undefined ? browser : `${browser} on ${system}`;
}

/** The label that the device of a request gets. */
export const labelOf = (ctx: Ctx): string => deviceLabel(ctx.req.headers.get('user-agent'));
