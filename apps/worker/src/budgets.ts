/** The most queries one request or one dispatcher run makes; D1's Free plan stops at 50. */
export const MAX_QUERIES = 45;

/** How many times D1's own counts of rows are what local D1 counts; 1 until they have been compared. */
export const D1_CALIBRATION: { read: number; written: number } = { read: 1, written: 1 };

/** The most one scenario may cost: queries, rows read (with a quarter to spare) and rows written. */
export type Budget = { queries: number; read: number; written: number };

/**
 * What each scenario of each route may cost, by "<METHOD> <path>#<scenario>", and of each job, by
 * "job <kind or id>#<scenario>". A job's figures are the most that one whole run of the dispatcher costs
 * while it does the job. The figures of a route that is not built yet come from the design; building it
 * makes them exact.
 */
export const BUDGETS: Record<string, Budget> = {
  'GET /api/health#ok': { queries: 1, read: 8, written: 0 },
  'POST /api/sync#nothing-new': { queries: 3, read: 33, written: 0 },
  'POST /api/sync#one-op': { queries: 12, read: 35, written: 5 },
  'POST /api/sync#fifty-ops': { queries: 11, read: 333, written: 203 },
  'POST /api/sync#full-page': { queries: 4, read: 757, written: 1 },
  'GET /api/groups/:group/bootstrap#first': { queries: 7, read: 1394, written: 3 },
  'GET /api/groups/:group/bootstrap#later': { queries: 4, read: 1142, written: 1 },
  'GET /api/groups/:group/history#page': { queries: 5, read: 260, written: 3 },
  'POST /api/join/peek#open': { queries: 4, read: 10, written: 0 },
  'POST /api/join#new': { queries: 10, read: 22, written: 10 },
  'POST /api/join#new-name': { queries: 11, read: 26, written: 14 },
  'POST /api/join#again': { queries: 6, read: 14, written: 0 },
  'POST /api/invites/check#good': { queries: 2, read: 18, written: 0 },
  'POST /api/auth/signin#known': { queries: 10, read: 38, written: 7 },
  'POST /api/auth/signup#invited': { queries: 14, read: 57, written: 34 },
  'POST /api/auth/fresh#password': { queries: 10, read: 38, written: 7 },
  'POST /api/auth/password-changed#changed': { queries: 13, read: 59, written: 14 },
  'POST /api/auth/reset#sent': { queries: 4, read: 22, written: 3 },
  'POST /api/auth/recovery#good': { queries: 9, read: 43, written: 12 },
  'POST /api/auth/signout#signed-in': { queries: 6, read: 30, written: 4 },
  'POST /api/auth/pwned-range#counted': { queries: 4, read: 19, written: 4 },
  'POST /api/auth/passkey/options#signin': { queries: 1, read: 15, written: 0 },
  'POST /api/auth/passkey/verify#signin': { queries: 10, read: 39, written: 13 },
  'PUT /api/push/subscription#new': { queries: 4, read: 10, written: 3 },
  'DELETE /api/push/subscription#known': { queries: 2, read: 3, written: 1 },
  'POST /api/auth/signin#unanswered': { queries: 12, read: 52, written: 10 },
  'POST /api/auth/signin#new': { queries: 9, read: 39, written: 11 },
  'POST /api/auth/signin#reset': { queries: 11, read: 58, written: 16 },
  'POST /api/auth/passkey/options#fresh': { queries: 2, read: 18, written: 0 },
  'POST /api/auth/passkey/options#add': { queries: 4, read: 20, written: 0 },
  'POST /api/auth/passkey/verify#add': { queries: 10, read: 40, written: 11 },
  'POST /api/auth/passkey/verify#fresh': { queries: 11, read: 38, written: 9 },
  'POST /api/auth/passkey/options#signup': { queries: 2, read: 18, written: 0 },
  'POST /api/auth/passkey/verify#signup': { queries: 14, read: 57, written: 37 },
  'job alert#twenty-phones': { queries: 11, read: 155, written: 18 },
  'job owner_alert#twenty-phones': { queries: 10, read: 117, written: 15 },
  'job analytics#totals': { queries: 8, read: 52, written: 16 },
  'job purge_group#crowded': { queries: 21, read: 11692, written: 1508 },
  'job sweep:alerts#all-passed': { queries: 11, read: 168, written: 82 },
  'job sweep:counters#full-page': { queries: 9, read: 8794, written: 1013 },
  'job sweep:devices#full-page': { queries: 10, read: 3294, written: 413 },
  'job sweep:invites#full-page': { queries: 9, read: 8794, written: 1013 },
  'job sweep:retention#full-page': { queries: 18, read: 10048, written: 1513 },
  'job sweep:dormant#fifty-groups': { queries: 16, read: 860, written: 363 },
  'job sweep:refold#long-histories': { queries: 15, read: 17402, written: 15 },
  'job run#full': { queries: 32, read: 11709, written: 1508 },
  'job idle#any': { queries: 4, read: 39, written: 2 },
};
