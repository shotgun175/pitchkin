/** The limits of a sync and of the reads beside it, shared so that the phone sizes what it sends by them. */
export const SYNC_LIMITS = {
  /** Ops in one request. */
  ops: 50,
  /** Bytes of one request's body. */
  bodyBytes: 524_288,
  /** The sum of the ops' sync weights in one request. */
  weight: 5_000,
  /**
   * The sum of what the ops of one request bring, as syncNames counts it: names, and text and item
   * lines in names. It does not bound what stands in the groups they are about, such as the balances
   * of 200 names in 20 currencies, which only a count after the read can.
   */
  seats: 2_500,
  /** The names a guest of a group leaves free below the most it can have. */
  guestSeatMargin: 50,
  /** Op rows in one pulled page. */
  pageRows: 300,
  /** Bytes of state, patch and delta text in one pulled page. */
  pageBytes: 524_288,
  /** Entities on one bootstrap page. */
  bootstrapRows: 300,
  /** The newest ops that come with the first bootstrap page. */
  recentOps: 100,
  /** Bytes of state, patch and delta text in them. */
  recentBytes: 262_144,
  /** Ops on one page of older history. */
  historyRows: 100,
  /** A phone further behind than this many ops loads the group again instead of pulling. */
  farBehind: 2_000,
  /** Groups whose cursors one request may carry. */
  groupsPerRequest: 500,
  /** Earlier ops of the entity that a conflict answers with. */
  sinceRows: 100,
  /** Bytes of the ops that all conflicts of one answer bring. */
  conflictBytes: 262_144,
};
