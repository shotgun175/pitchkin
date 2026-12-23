/** The headers of every answer of the API, beside its type. */
const API_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy':
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; sandbox",
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  'X-Robots-Tag': 'noindex, nofollow',
};

/** The two types an answer can have. */
const TYPES = {
  json: 'application/json; charset=utf-8',
  problem: 'application/problem+json; charset=utf-8',
};

/** Gives an answer its type, the headers of the API and its cookies, over whatever it had. */
export function finished(
  response: Response,
  type: keyof typeof TYPES,
  cookies: readonly string[],
): Response {
  const headers = new Headers(response.headers);
  headers.set('Content-Type', TYPES[type]);
  for (const [name, value] of Object.entries(API_HEADERS)) headers.set(name, value);
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(response.body, { status: response.status, headers });
}
