import { HOT_STATEMENTS } from '@pitchkin/db';
import type { Stmt } from '../ports/db';
import type { Ctx } from '../route';
import { SESSION_SECONDS, sessionCookie } from './cookies';
import { deviceLabel } from './label';
import { newDevice } from './mint';

/** A phone without an account: its id, the statement that stores it, and the cookie that signs it in. */
export type NewGuest = { id: string; insert: Stmt; cookie: string };

/** Makes the device of a guest. Its cookie must go out only once its row is stored. */
export async function newGuest({ deps, req, now }: Ctx, locale: string): Promise<NewGuest> {
  const { id, secret, hash } = await newDevice(deps.rng);
  const label = deviceLabel(req.headers.get('user-agent'));
  const expiresAt = now + SESSION_SECONDS * 1_000;
  return {
    id,
    insert: { sql: HOT_STATEMENTS.insertDevice, params: [id, hash, label, locale, now, expiresAt] },
    cookie: sessionCookie(deps.env, id, secret),
  };
}
