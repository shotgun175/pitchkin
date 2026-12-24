import type { PhoneOp } from '@pitchkin/engine';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { person, type Who } from '../helpers/apply';
import { ANA, BO, join, run, shared } from '../helpers/join';
import { renames } from '../helpers/plan';
import { given, send } from '../helpers/sync';

beforeEach(() => given());
afterEach(() => overrideDeps(null));

/** What a name is called now, and how many ops it has. */
const nameOf = async (g: string, seat: string): Promise<unknown> =>
  (
    await run(
      `SELECT s.name, (SELECT count(*) FROM ops o WHERE o.group_id = s.group_id AND o.entity_id = s.id) AS ops
      FROM seats s WHERE s.group_id = ?1 AND s.id = ?2`,
      ...[g, seat],
    )
  ).results[0];

/** Sends ops that all have to land. */
async function lands(who: Who, ops: PhoneOp[]): Promise<void> {
  const results = await send(who, ops);
  expect(results.map(({ status }) => status)).toEqual(ops.map(() => 200));
}

const FORBIDDEN = { status: 403, code: 'forbidden' };

describe.each([
  ['a guest', () => undefined],
  ['another account', () => person()],
])('%s and the name of somebody who has an account', (_who, make) => {
  /** Ana's group, and somebody else in it as Bo. */
  async function other(): Promise<{ g: string; ana: Who; phone: Who }> {
    const { g, ana } = await shared();
    return { g, ana, phone: (await join(g, { seat: BO }, await make())).phone };
  }

  it('cannot rename them under the id of a change that was no rename', async () => {
    const { g, phone } = await other();
    const [x, y] = [renames(ANA, 2, { hh: 'a' }, { g }), renames(ANA, 3, { hh: 'b' }, { g })];
    await lands(phone, [x]);
    await lands(phone, [y]);
    const before = await nameOf(g, ANA);
    for (const id of [x.id, y.id]) {
      const [result] = await send(phone, [{ ...renames(ANA, 2, { name: 'Evil' }, { g }), id }]);
      expect(result?.status).not.toBe(200);
    }
    const [first] = await send(phone, [{ ...renames(ANA, 2, { name: 'Evil' }, { g }), id: x.id }]);
    expect(first).toEqual({ id: x.id, ...FORBIDDEN });
    expect(await nameOf(g, ANA)).toEqual(before);
  });

  it('cannot give them a name under the id of a rename of before the claim', async () => {
    const { g, ana, phone } = await other();
    const [honest, later] = [
      renames(ANA, 2, { name: 'Anna' }, { g }),
      renames(ANA, 3, { hh: 'b' }, { g }),
    ];
    // Ana's name was free when it was renamed, and is claimed since.
    const claimed = 'UPDATE seats SET account_id = ?3 WHERE group_id = ?1 AND id = ?2';
    await run(claimed, g, ANA, null);
    await lands(phone, [honest]);
    await lands(phone, [later]);
    await run(claimed, g, ANA, ana.account);
    const before = await nameOf(g, ANA);
    expect(before).toMatchObject({ name: 'Anna' });
    for (const p of [{ name: 'Evil' }, { name: 'Anna', hh: 'c' }, { name: null }]) {
      const [result] = await send(phone, [{ ...renames(ANA, 2, p, { g }), id: honest.id }]);
      expect(result).toEqual({ id: honest.id, ...FORBIDDEN });
    }
    // Whoever sent it, sends it again and hears that it landed.
    expect((await send(phone, [honest]))[0]).toMatchObject({
      ...{ id: honest.id, status: 409, code: 'conflict' },
      since: [{ op_id: honest.id }, { op_id: later.id }],
    });
    // Not once an older copy of the ledger came back: its revisions are not those of then.
    await run('UPDATE groups SET epoch = 2 WHERE id = ?1', g);
    expect(await send(phone, [honest])).toEqual([{ id: honest.id, ...FORBIDDEN }]);
    expect(await nameOf(g, ANA)).toEqual(before);
  });
});
