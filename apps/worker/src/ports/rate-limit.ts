/** The kinds of request that anyone may send without a session, each limited by itself. */
export type AnonGroup =
  'signin' | 'reset' | 'recovery' | 'join' | 'passkey' | 'pwned' | 'invite' | 'signup';

/** Says whether an address may send one more request of a kind. */
export interface RateLimit {
  allow(group: AnonGroup, ip: string): Promise<boolean>;
}

/** The part of Cloudflare's rate limiting binding that is used. */
type Limiter = { limit(options: { key: string }): Promise<{ success: boolean }> };

/**
 * The limit over Cloudflare's binding. The address goes there and nowhere else, and Cloudflare holds
 * it in memory only. Without a binding, as in the test environments, every request may pass.
 */
export function anonLimit(binding: Limiter | undefined): RateLimit {
  return {
    allow: async (group, ip) =>
      binding === undefined || (await binding.limit({ key: `${group}:${ip}` })).success,
  };
}
