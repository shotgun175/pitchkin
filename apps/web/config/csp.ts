import type { Flavor } from './flavor.ts';

/**
 * The one style attribute of the app: SvelteKit's own, on the hidden line that reads the title of a new
 * page to a screen reader. npm run check:build fails when an update of SvelteKit changes it.
 */
export const ANNOUNCER_STYLE =
  'position: absolute; left: 0; top: 0; clip: rect(0 0 0 0); clip-path: inset(50%); overflow: hidden; white-space: nowrap; width: 1px; height: 1px';
/** The hash of that style, which is all the policy allows. */
export const ANNOUNCER_HASH = 'sha256-S8qMpvofolR8Mpjy4kQvEm7m1q8clzU4dfDH0AmvZjo=';

/**
 * Gives the content policy of a build. SvelteKit adds the hash of the script that starts the app, and
 * writes the policy into a meta tag.
 *
 * @param flavor The build.
 * @returns The sources of each directive, without quotes, as SvelteKit takes them.
 */
export function cspDirectives(flavor: Flavor): Record<string, string[]> {
  const isLocal = flavor.name === 'e2e' || flavor.name === 'dev';
  return {
    'default-src': ['none'],
    'script-src': ['self'],
    'style-src': ['self'],
    'style-src-attr': ['unsafe-hashes', ANNOUNCER_HASH],
    'img-src': ['self', 'blob:'],
    'font-src': ['self'],
    'connect-src': [
      'self',
      'https://identitytoolkit.googleapis.com',
      'https://securetoken.googleapis.com',
      // The sign-in emulator.
      ...(isLocal ? ['http://127.0.0.1:9099'] : []),
    ],
    'worker-src': ['self'],
    'manifest-src': ['self'],
    'media-src': ['none'],
    'frame-src': ['none'],
    'child-src': ['none'],
    'object-src': ['none'],
    'base-uri': ['none'],
    'form-action': ['none'],
    'require-trusted-types-for': ['script'],
    'trusted-types': ['svelte-trusted-html', 'sveltekit-trusted-url', 'default'],
  };
}

/**
 * What apps/web/static/_headers must hold. It is here a second time so that no change of it goes unseen. No
 * file may be kept without asking, not even a hashed one: the server gives the page, as a success, for a
 * file that it does not have, and a browser would show that in place of a script for as long as it is kept.
 */
export const HEADERS = `/*
  Cache-Control: no-cache
  Content-Security-Policy: frame-ancestors 'none'; object-src 'none'; base-uri 'none'
  X-Frame-Options: DENY
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Resource-Policy: same-origin
  Origin-Agent-Cluster: ?1
  Strict-Transport-Security: max-age=63072000; includeSubDomains
  X-Robots-Tag: noindex, nofollow
  Permissions-Policy: accelerometer=(), autoplay=(), bluetooth=(), browsing-topics=(), camera=(), display-capture=(), encrypted-media=(), fullscreen=(self), geolocation=(), gyroscope=(), hid=(), identity-credentials-get=(), idle-detection=(), local-fonts=(), magnetometer=(), microphone=(), midi=(), otp-credentials=(), payment=(), picture-in-picture=(), publickey-credentials-create=(self), publickey-credentials-get=(self), screen-wake-lock=(), serial=(), storage-access=(), usb=(), window-management=(), xr-spatial-tracking=()
/service-worker.js
  ! Content-Security-Policy
  Content-Security-Policy: default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self'
/ocr/*
  ! Content-Security-Policy
  Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'
/.well-known/security.txt
  Content-Type: text/plain; charset=utf-8
`;
