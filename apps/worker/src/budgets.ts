/** The most queries one request or one dispatcher run makes; D1's Free plan stops at 50. */
export const MAX_QUERIES = 45;

/** How many times D1's own counts of rows are what local D1 counts; 1 until they have been compared. */
export const D1_CALIBRATION: { read: number; written: number } = { read: 1, written: 1 };

/** The most one scenario may cost: queries, rows read (with a quarter to spare) and rows written. */
export type Budget = { queries: number; read: number; written: number };

/**
 * What each scenario of each route may cost, by "<METHOD> <path>#<scenario>", and of each job, by
 * "job <kind or id>#<scenario>". A job's figures are the most that one whole run of the dispatcher costs
 * while it does the job. Each figure is measured by a test.
 */
export const BUDGETS: Record<string, Budget> = {
  'GET /api/health#ok': { queries: 1, read: 8, written: 0 },
  'POST /api/sync#nothing-new': { queries: 3, read: 33, written: 0 },
  'POST /api/sync#one-op': { queries: 12, read: 35, written: 5 },
  'POST /api/sync#fifty-ops': { queries: 11, read: 333, written: 203 },
  'POST /api/sync#full-page': { queries: 4, read: 757, written: 1 },
  // Of a page that ends its group, which asks once more whether it left something out.
  'GET /api/groups/:group/bootstrap#first': { queries: 8, read: 1394, written: 3 },
  'GET /api/groups/:group/bootstrap#later': { queries: 5, read: 1142, written: 1 },
  'GET /api/groups/:group/history#page': { queries: 5, read: 260, written: 3 },
  'POST /api/join/peek#open': { queries: 4, read: 10, written: 0 },
  'POST /api/join#new': { queries: 10, read: 18, written: 10 },
  'POST /api/join#new-name': { queries: 12, read: 26, written: 14 },
  'POST /api/join#again': { queries: 6, read: 12, written: 0 },
  // A group with as many names as one may have. One address without a session may send 43,200 of these a
  // day, 30 a minute, so what it can repeat must cost a few rows: 3 for a peek, 5 or 6 for a join
  // that is refused, which is 129,600 to 259,200 rows of the day's 5,000,000. An isolate that has not seen the
  // group for 30 seconds, or not since it changed, reads all names once: the lines with 254 and 258.
  'POST /api/join/peek#full': { queries: 3, read: 254, written: 0 },
  'POST /api/join/peek#full-again': { queries: 2, read: 4, written: 0 },
  'POST /api/join#full-refused': { queries: 4, read: 8, written: 0 },
  'POST /api/join#full-no-room': { queries: 5, read: 258, written: 0 },
  'POST /api/join#full-no-room-again': { queries: 4, read: 7, written: 0 },
  'POST /api/join#full-listed': { queries: 10, read: 18, written: 10 },
  'POST /api/join#full-new-name': { queries: 12, read: 207, written: 15 },
  'POST /api/invites/check#good': { queries: 2, read: 18, written: 0 },
  'POST /api/auth/signin#known': { queries: 9, read: 37, written: 6 },
  'POST /api/auth/signup#invited': { queries: 14, read: 57, written: 35 },
  'POST /api/auth/fresh#password': { queries: 9, read: 37, written: 6 },
  'POST /api/auth/password-changed#changed': { queries: 12, read: 60, written: 13 },
  'POST /api/auth/reset#sent': { queries: 4, read: 22, written: 3 },
  'POST /api/auth/recovery#good': { queries: 9, read: 43, written: 12 },
  'POST /api/auth/signout#signed-in': { queries: 6, read: 30, written: 4 },
  'POST /api/auth/pwned-range#counted': { queries: 4, read: 19, written: 4 },
  'POST /api/auth/passkey/options#signin': { queries: 1, read: 15, written: 0 },
  'POST /api/auth/passkey/verify#signin': { queries: 10, read: 39, written: 13 },
  'PUT /api/push/subscription#new': { queries: 4, read: 10, written: 3 },
  'DELETE /api/push/subscription#known': { queries: 2, read: 3, written: 1 },
  'POST /api/auth/signin#unanswered': { queries: 11, read: 53, written: 9 },
  'POST /api/auth/signin#new': { queries: 8, read: 38, written: 10 },
  'POST /api/auth/signin#reset': { queries: 10, read: 59, written: 15 },
  'POST /api/auth/passkey/options#fresh': { queries: 2, read: 18, written: 0 },
  'POST /api/auth/passkey/options#add': { queries: 4, read: 20, written: 0 },
  'POST /api/auth/passkey/verify#add': { queries: 10, read: 40, written: 11 },
  'POST /api/auth/passkey/verify#fresh': { queries: 11, read: 38, written: 9 },
  'POST /api/auth/passkey/options#signup': { queries: 2, read: 18, written: 0 },
  'POST /api/auth/passkey/verify#signup': { queries: 14, read: 57, written: 37 },
  'job alert#twenty-phones': { queries: 11, read: 222, written: 18 },
  'job owner_alert#twenty-phones': { queries: 10, read: 193, written: 15 },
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
