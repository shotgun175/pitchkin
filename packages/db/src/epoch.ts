/**
 * Moves the epoch of every group a restore took back, so phones load it again: ?1 is [{g, h, ep}],
 * each group's head and epoch before the restore, and ?2 the time of the restore in ms. A group whose
 * head did not go back keeps the larger of its two epochs, and one that is gone is ignored. Not a hot
 * statement: it runs once, by hand, after a restore.
 */
export const epochBump = `UPDATE groups SET epoch = CASE WHEN groups.head_seq < c.value->>'h' THEN ?2
  ELSE max(groups.epoch, coalesce(c.value->>'ep', 0)) END
FROM json_each(?1) AS c WHERE groups.id = c.value->>'g'`;
