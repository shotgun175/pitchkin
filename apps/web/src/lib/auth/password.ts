import { call } from './api';

/** How long a password must be, and may be, as the password policy of the sign-in service has it. */
const LEAST = 15;
const MOST = 4_096;
/** How much of the sum leaves the phone. */
const PREFIX = 5;

/**
 * Says whether a password has a good length; there is no other rule. The sign-in service may count an
 * emoji once or twice, so each end takes the count that it cannot refuse.
 */
export function checkPassword(p: string): 'ok' | 'short' | 'long' {
  if (p.length > MOST) return 'long';
  return Array.from(p).length < LEAST ? 'short' : 'ok';
}

/** The SHA-1 of a password in hex, which is how the list of leaked ones has them. */
async function sumOf(p: string): Promise<string> {
  const sum = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(p));
  return Array.from(new Uint8Array(sum), (byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

/**
 * Says whether a password is in the list of leaked ones. The server learns five characters of its sum,
 * which hundreds of others share, and the rest is compared here. It is false when nobody can say: the
 * check is a help and keeps nobody out.
 */
export async function breached(p: string): Promise<boolean> {
  try {
    const sum = await sumOf(p);
    const answer = await call<{ range: unknown }>('POST', '/api/auth/pwned-range', {
      prefix: sum.slice(0, PREFIX),
    });
    if (!answer.ok || typeof answer.body.range !== 'string') return false;
    const rest = sum.slice(PREFIX);
    return answer.body.range.split('\n').some((line) => {
      const [name = '', count = ''] = line.trim().split(':');
      // Lines with a count of 0 only hide how long the list is.
      return name.toUpperCase() === rest && /[1-9]/.test(count);
    });
  } catch {
    return false;
  }
}
