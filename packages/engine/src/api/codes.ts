/** Every error code an API answer can carry, with its HTTP status. */
export const ERROR_STATUS = {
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
} as const;

/** An error code of the API. */
export type ErrorCode = keyof typeof ERROR_STATUS;

/** Why one op of a sync was refused with 422. */
export type RejectReason =
  | 'kind_not_supported'
  | 'seat_unknown'
  | 'seat_inactive'
  | 'seat_taken'
  | 'file_not_ready'
  | 'id_taken'
  | 'group_deleted'
  | 'group_not_deleted'
  | 'bulk_running'
  | 'not_undoable'
  | 'balance_cap'
  | 'seat_cap'
  | 'currency_cap'
  | 'target_missing'
  | 'invalid';
