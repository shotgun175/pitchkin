/**
 * Moves the epoch of the groups after a restore, so that phones load them again: ?1 is [{g, ep, same}],
 * every group there was before it with its epoch, and ?2 the time of the restore in ms. A head that did
 * not go back proves nothing, for another op may have the same number by now, as when a restore is undone.
 * So a group stays only when `same` is 1, which says that it was compared row by row and is the same in
 * both copies; then it keeps the larger of its two epochs. All others get an epoch above both, even if the
 * clock went back, and so does one that is not in ?1, because it was erased since the copy was made. Not a
 * hot statement: it runs once, by hand, after a restore.
 */
export const epochBump = `UPDATE groups SET epoch = coalesce((
  SELECT CASE WHEN c.value->>'same' = 1 THEN max(groups.epoch, coalesce(c.value->>'ep', 0))
    ELSE max(?2, groups.epoch + 1, coalesce(c.value->>'ep', 0) + 1) END
  FROM json_each(?1) AS c WHERE c.value->>'g' = groups.id), max(?2, groups.epoch + 1))`;
