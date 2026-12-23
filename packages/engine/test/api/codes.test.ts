import { describe, expect, it } from 'vitest';
import { ERROR_STATUS } from '../../src/api/codes';
import { ACCOUNT_EVENT_KINDS, CSP_DIRECTIVES, SECURITY_ALERT_KINDS } from '../../src/api/events';
import { SYNC_LIMITS } from '../../src/api/limits';
import { PHONE_KINDS } from '../../src/api/sync';
import { SUPPORTED_KINDS } from '../../src/schemas/validate';
import { MAX_GROUP_SEATS } from '../../src/text/normalize';

describe('the API vocabulary', () => {
  it('keeps every error code and its status, because released phones know them', () => {
    expect(ERROR_STATUS).toEqual({
      invalid: 400,
      signed_out: 401,
      device_revoked: 401,
      token_invalid: 401,
      passkey_invalid: 401,
      code_invalid: 401,
      challenge_invalid: 401,
      bad_origin: 403,
      forbidden: 403,
      fresh_signin_required: 403,
      no_account: 403,
      account_deactivated: 403,
      not_found: 404,
      invite_invalid: 404,
      conflict: 409,
      busy: 409,
      already_signed_in: 409,
      too_large: 413,
      too_heavy: 413,
      bad_type: 415,
      misdirected: 421,
      rejected: 422,
      name_invalid: 422,
      rate_limited: 429,
      daily_cap: 429,
      group_daily_cap: 429,
      reset_busy: 429,
      internal: 500,
      maintenance: 503,
      misconfigured: 503,
      upstream_unavailable: 503,
      quota_exhausted: 503,
    });
  });

  it('lets a phone send 14 kinds, all of which the engine accepts, and none the Worker keeps for itself', () => {
    expect(PHONE_KINDS.size).toBe(14);
    expect([...PHONE_KINDS].filter((kind) => !SUPPORTED_KINDS.has(kind))).toEqual([]);
    for (const kind of [
      'seat.claim',
      'seat.unclaim',
      'seat.remove',
      'seat.merge',
      'seat.forget',
      'device.join',
      'device.signout',
      'redact',
      'file.purge',
    ] as const)
      expect(PHONE_KINDS.has(kind), kind).toBe(false);
  });

  it('keeps the sync limits', () => {
    expect(SYNC_LIMITS).toEqual({
      ops: 50,
      bodyBytes: 524_288,
      weight: 5_000,
      seats: 2_500,
      guestSeatMargin: 50,
      pageRows: 300,
      pageBytes: 524_288,
      bootstrapRows: 300,
      recentOps: 100,
      recentBytes: 262_144,
      historyRows: 100,
      farBehind: 2_000,
      groupsPerRequest: 500,
      sinceRows: 100,
      conflictBytes: 262_144,
    });
    expect(SYNC_LIMITS.guestSeatMargin).toBeLessThan(MAX_GROUP_SEATS);
  });

  it('lists 24 account events, 13 of which alert, and each directive once', () => {
    expect(new Set(ACCOUNT_EVENT_KINDS).size).toBe(24);
    expect(ACCOUNT_EVENT_KINDS).toHaveLength(24);
    expect(new Set(SECURITY_ALERT_KINDS).size).toBe(13);
    expect(new Set(CSP_DIRECTIVES).size).toBe(CSP_DIRECTIVES.length);
    expect(CSP_DIRECTIVES).toContain('style-src-attr');
  });
});
