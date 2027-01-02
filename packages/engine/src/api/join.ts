import * as v from 'valibot';
import { checkAt, entityId, seatId, text } from '../schemas/common';
import { LIMITS } from '../text/normalize';
import { linkSecret, locale } from './fields';
import type { Me } from './sync';

/** Looking at a group behind a link before joining. */
export const JoinPeekSchema = v.strictObject({ group: entityId, secret: linkSecret }, 'type');
/** A peek's body. */
export type JoinPeek = v.InferOutput<typeof JoinPeekSchema>;

/**
 * Joining a group by its link, as one of its names or as a new one; exactly one of the two. The phone
 * makes the id of a new name, as it does for every other thing it adds, so that a join whose answer was
 * lost can be sent again: the name is there by then, and the join takes it.
 */
export const JoinSchema = v.pipe(
  v.strictObject(
    {
      group: entityId,
      secret: linkSecret,
      seat: v.exactOptional(seatId),
      newSeat: v.exactOptional(
        v.strictObject({ id: seatId, name: text('line', LIMITS.seatName) }, 'type'),
      ),
      restore: v.exactOptional(v.boolean('type')),
      locale,
    },
    'type',
  ),
  checkAt('seat', (s) => (s.seat === undefined) !== (s.newSeat === undefined), 'invalid'),
);
/** A join's body. */
export type Join = v.InferOutput<typeof JoinSchema>;

/** A name of a group that nobody's account has claimed. */
export type OpenSeat = { id: string; name: string };

/** What a peek shows; deleted marks a group put away for being unused, which a join can bring back. */
export type JoinPeekReply =
  | { name: string; seats: OpenSeat[] }
  | { deleted: true; restorable_until: number; name: string; seats: OpenSeat[] };

/** The group joined, the name the phone holds there, and who the phone is since then. */
export type JoinReply = { group: string; seat: string; me: Me };
