import { deriveId, PHONE_KINDS, utf8Length, type OpResult, type PhoneOp } from '@pitchkin/engine';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import {
  adds,
  ana,
  ANA,
  bill,
  bo,
  comments,
  creates,
  G,
  guest,
  H,
  op,
  puts,
  refused,
  renames,
  seatNo,
  SECRET,
  startedGroup,
  Tables,
  TODAY,
  TRIP,
  uuid,
} from '../helpers/plan';

const E = uuid(1);
const C = uuid(2);
const [S0, S1, S2, S3] = [seatNo(0), seatNo(1), seatNo(2), seatNo(3)] as const;

/** The status and, of a refusal, the reason of each result. */
const told = (results: readonly OpResult[]): unknown[] =>
  results.map((result) => ('reason' in result ? [result.status, result.reason] : result.status));

describe('a new group', () => {
  it('takes two names and a bill in one request, as seqs 1 to 6', () => {
    const tables = new Tables();
    const ops = [creates(), adds(S1), adds(S2, 'Cy'), puts(E, 0, bill(E, [S0, S1, S2]))];
    const { results, writes } = tables.send(ana, ops);
    expect(results).toEqual([
      { id: ops[0]?.id, status: 200, seq: 1, rev: 1 },
      { id: ops[1]?.id, status: 200, seq: 4, rev: 1 },
      { id: ops[2]?.id, status: 200, seq: 5, rev: 1 },
      { id: ops[3]?.id, status: 200, seq: 6, rev: 1 },
    ]);
    const root = ops[0]?.id as string;
    expect(
      writes.ops.map(({ seq, op_id, kind, rev, prev_seq }) => [seq, op_id, kind, rev, prev_seq]),
    ).toEqual([
      [1, root, 'group.create', 1, null],
      [2, deriveId(root, 'seat.add'), 'seat.add', 1, null],
      [3, deriveId(root, 'seat.claim'), 'seat.claim', 2, 2],
      [4, ops[1]?.id, 'seat.add', 1, null],
      [5, ops[2]?.id, 'seat.add', 1, null],
      [6, ops[3]?.id, 'expense.put', 1, null],
    ]);
    expect(JSON.parse(writes.ops[2]?.state ?? '')).toEqual({
      name: 'Ana',
      acct: ANA,
      st: 'active',
    });
    // Everything in the new group acts as its creator's name there.
    for (const each of writes.ops)
      expect(each).toMatchObject({
        g: G,
        actor_seat_id: S0,
        actor_kind: 'account',
        device_id: 'alias-device-ana',
        client_at: TEST_EPOCH - 5,
        created_at: TEST_EPOCH,
        schema_v: 1,
      });
    expect(writes.groups).toEqual([
      {
        g: G,
        kind: 'group',
        name: TRIP.name,
        link_secret: SECRET,
        created_by: ANA,
        created_at: TEST_EPOCH,
      },
    ]);
    // A group that does not exist yet has no head to guard: its key does that.
    expect(writes.heads).toEqual([]);
    expect(
      writes.seatInserts.map(({ id, account_id, rev, last_seq }) => [
        id,
        account_id,
        rev,
        last_seq,
      ]),
    ).toEqual([
      [S0, ANA, 2, 3],
      [S1, null, 1, 4],
      [S2, null, 1, 5],
    ]);
    expect(writes.seatInserts[0]?.claimed_at).toBe(TEST_EPOCH);
    const bytes = writes.ops.reduce(
      (sum, each) => sum + utf8Length(`${each.state}${each.patch ?? ''}${each.delta ?? ''}`),
      0,
    );
    expect(writes.groupsAfter).toEqual([
      {
        g: G,
        head_seq: 6,
        name: TRIP.name,
        rev: 1,
        last_seq: 1,
        balances: JSON.stringify(tables.balances()),
        link_secret: SECRET,
        link_epoch: 1,
        join_epoch: 0,
        deleted_at: null,
        purge_after: null,
        last_activity_at: TEST_EPOCH,
        quota_day: TODAY,
        quota_base_seq: 0,
        quota_bytes: bytes,
        quota_guest_resets: 0,
        quota_account_resets: 0,
        quota_guest_deletes: 0,
        quota_account_deletes: 0,
      },
    ]);
    // An op of a phone counts once, whatever it takes to write it.
    expect(writes.deviceOps).toEqual({ id: ana.device, day: TODAY, n: 4, bytes });
  });

  it('answers the same request again as replays and writes nothing', () => {
    const tables = new Tables();
    const ops = [creates(), adds(S1), puts(E, 0, bill(E, [S0, S1])), comments(C, E)];
    const { results } = tables.send(ana, ops);
    const again = tables.send(ana, ops);
    expect(again.results).toEqual(results.map((result) => ({ ...result, replay: 1 })));
    expect(again.writes.ops).toEqual([]);
    expect(again.writes.heads).toEqual([]);
    expect(again.writes.deviceOps).toBeNull();
  });

  it('is for accounts only, and a refusal stops nothing beside it', () => {
    const tables = startedGroup();
    const ops = [creates(H), puts(E, 0, bill(E, [S1])), adds(S1, 'Bo', { g: H })];
    expect(told(tables.send(guest(), ops).results)).toEqual([403, 200, 404]);
    expect(tables.groups.has(H)).toBe(false);
  });

  it('is a replay for the account that made it only, and only with its op id', () => {
    const tables = new Tables();
    const first = creates();
    tables.one(ana, first);
    expect(refused(tables, first)).toEqual({
      id: first.id,
      status: 200,
      seq: 1,
      rev: 1,
      replay: 1,
    });
    expect(refused(tables, first, bo)).toMatchObject({ status: 422, reason: 'id_taken' });
    expect(refused(tables, creates())).toMatchObject({ status: 422, reason: 'id_taken' });
    expect(refused(tables, first, guest())).toMatchObject({ status: 403, code: 'forbidden' });
  });

  it.each(['friend', 'personal'])('cannot be a %s group yet', (kind) => {
    const create = { kind, seat: { id: S0, name: 'Ana' }, link: SECRET };
    expect(refused(new Tables(), creates(G, { create }))).toMatchObject({
      status: 422,
      code: 'rejected',
      reason: 'kind_not_supported',
    });
  });

  it('is checked before any of its three ops is written', () => {
    const tables = new Tables();
    const states: [object, object][] = [
      [
        { ...TRIP, name: ' ' },
        { code: 'name_invalid', reason: 'invalid' },
      ],
      [
        { ...TRIP, cur: 'XXQ' },
        { code: 'rejected', issues: [{ path: 'cur', code: 'currency' }] },
      ],
      [
        { ...TRIP, del: 1 },
        { code: 'rejected', issues: [{ path: 'del', code: 'invalid' }] },
      ],
      [{ ...TRIP, av: uuid(9) }, { reason: 'file_not_ready' }],
      [
        { ...TRIP, defSplit: { m: 'percent', w: { [S0]: 1 } } },
        { reason: 'invalid', issues: [{ path: 'defSplit', code: 'invalid' }] },
      ],
      [
        { ...TRIP, defSplit: { m: 'equal', w: { [S1]: 1 } } },
        { reason: 'seat_unknown', seat: S1 },
      ],
    ];
    for (const [s, answer] of states)
      expect(refused(tables, creates(G, { s }))).toMatchObject({ status: 422, ...answer });
    const own = { ...TRIP, defSplit: { m: 'shares', w: { [S0]: 1_000 } } };
    expect(tables.one(ana, creates(G, { s: own }))).toMatchObject({ status: 200 });
  });

  it('keeps the name of its creator from an op that adds the same id beside it', () => {
    const { results } = new Tables().send(ana, [creates(), adds(S0)]);
    expect(told(results)).toEqual([200, [422, 'id_taken']]);
  });
});

describe('a write to a group', () => {
  it('has a row for every kind of create, and guards the head it was planned on', () => {
    const tables = startedGroup();
    const ops = [puts(E, 0, bill(E, [S0, S1])), comments(C, E)];
    const { writes } = tables.send(ana, ops);
    expect(writes.heads).toEqual([{ g: G, h: 5, del: 0 }]);
    const effect = JSON.stringify({ USD: { [S0]: 500, [S1]: -500 } });
    const common = { group_id: G, rev: 1, deleted: 0, file_ids: null };
    expect(writes.entityInserts).toEqual([
      {
        ...common,
        id: E,
        kind: 'expense',
        last_seq: 6,
        last_op_id: ops[0]?.id,
        created_seq: 6,
        effect,
        parent_id: null,
      },
      {
        ...common,
        id: C,
        kind: 'comment',
        last_seq: 7,
        last_op_id: ops[1]?.id,
        created_seq: 7,
        effect: null,
        parent_id: E,
      },
    ]);
    expect(writes.ops.map(({ delta }) => delta)).toEqual([effect, null]);
    expect(tables.balances()).toEqual({ USD: { [S0]: 500, [S1]: -500 } });
  });
});

describe('who asks', () => {
  it('learns nothing of a group they are not in', () => {
    const tables = startedGroup();
    const ops = [
      puts(E, 0, bill(E, [S1])),
      op('unsupported'),
      op('malformed', { of: 'expense.put', issues: [{ path: 'b', code: 'type' }] }),
      op('group.delete', { b: 1 }),
      puts(E, 0, bill(E, [S1]), { g: H }),
    ];
    for (const phoneOp of ops)
      expect(refused(tables, phoneOp, bo)).toEqual({
        id: phoneOp.id,
        status: 404,
        code: 'not_found',
      });
  });

  it('is written down as the name they hold and how they hold it, whatever the phone', () => {
    const tables = startedGroup();
    // The device of an account that is a guest in G and holds a name of its own in H.
    const caller = { ...bo, grants: { [G]: S2 } };
    tables.send(bo, [creates(H)]);
    const other = uuid(3);
    const ops = [puts(E, 0, bill(E, [S1])), puts(other, 0, bill(other, [S0]), { g: H })];
    const { writes } = tables.send(caller, ops);
    expect(
      writes.ops.map(({ g, actor_seat_id, actor_kind }) => [g, actor_seat_id, actor_kind]),
    ).toEqual([
      [G, S2, 'guest'],
      [H, S0, 'account'],
    ]);
  });
});

describe('an op a phone may not send', () => {
  it('is refused on its own, for a new kind and for every kind of the Worker', () => {
    const tables = startedGroup();
    const own = ['seat.claim', 'seat.unclaim', 'seat.remove', 'seat.merge', 'seat.forget'];
    for (const k of ['unsupported', 'payment.put', 'redact', ...own]) {
      expect(PHONE_KINDS.has(k as never)).toBe(false);
      const answer = refused(tables, op(k, { e: S1, b: 1, s: { name: 'Bo', st: 'active' } }));
      expect(answer, k).toMatchObject({
        status: 422,
        code: 'rejected',
        reason: 'kind_not_supported',
      });
    }
  });

  it('says what is wrong with a malformed one, and tells a name apart', () => {
    const tables = startedGroup();
    const issues = [{ path: 'create.seat.name', code: 'too_long' }];
    const answer = { status: 422, reason: 'invalid' };
    const bad = (of: string, found: object[], g = G): PhoneOp =>
      op('malformed', { of, g, issues: found });
    // A group that is to be made has no members yet.
    for (const g of [G, H])
      expect(refused(tables, bad('group.create', issues, g), bo)).toMatchObject({
        ...answer,
        code: 'name_invalid',
        issues,
      });
    const both = [...issues, { path: 'create.link', code: 'invalid' }];
    expect(refused(tables, bad('group.create', both, H))).toMatchObject({
      ...answer,
      code: 'rejected',
      issues: both,
    });
    expect(refused(tables, bad('expense.put', [{ path: 'b', code: 'type' }]))).toMatchObject({
      ...answer,
      code: 'rejected',
    });
    expect(refused(tables, bad('expense.put', issues, H))).toMatchObject({ status: 404 });
  });

  it('is told so before a replay is looked for', () => {
    const tables = startedGroup();
    const put = puts(E, 0, bill(E, [S1]));
    tables.one(ana, put);
    const same = { ...op('malformed', { of: 'expense.put', issues: [] }), id: put.id };
    expect(refused(tables, same)).toMatchObject({ status: 422, reason: 'invalid' });
  });
});

describe('a new name', () => {
  it.each([
    ['acct', { acct: ANA }],
    ['into', { into: S2 }],
    ['st', { st: 'removed' }],
    ['into', { st: 'merged' }],
    ['st', { st: 'merged', into: S2 }],
  ])('cannot come with a wrong %s', (path, change) => {
    const s = { name: 'Dee', st: 'active', ...change };
    expect(refused(startedGroup(), adds(S3, 'Dee', { s }))).toMatchObject({
      status: 422,
      code: 'rejected',
      reason: 'invalid',
      issues: [{ path }],
    });
  });

  it('is stored as it is normalized, in the op and in the seat', () => {
    const tables = startedGroup();
    const { writes } = tables.send(ana, [
      adds(S3, 'x', { s: { name: '  Chloe\u{301}   Lee ', hh: ' The   Lees ', st: 'active' } }),
      puts(E, 0, { ...bill(E, [S1]), d: ' Cafe\u{301}   au lait' }),
    ]);
    expect(writes.ops.map(({ state }) => JSON.parse(state) as unknown)).toMatchObject([
      { name: 'Chlo\u{E9} Lee', hh: 'The Lees' },
      { d: 'Caf\u{E9} au lait' },
    ]);
    expect(writes.seatInserts).toMatchObject([{ name: 'Chlo\u{E9} Lee', household: 'The Lees' }]);
  });

  it('is told that it is no name', () => {
    const add = adds(S3, '  ');
    expect(refused(startedGroup(), add)).toEqual({
      id: add.id,
      status: 422,
      code: 'name_invalid',
      reason: 'invalid',
      issues: [{ path: 'name', code: 'name_invalid' }],
    });
  });

  it('is a replay for the op that made it, however often it changed since', () => {
    const tables = startedGroup();
    const add = adds(S3);
    tables.one(ana, add);
    expect(tables.seats.get(G)?.at(-1)).toMatchObject({ created_seq: 6, created_op_id: add.id });
    for (let b = 1; b < 4; b += 1) tables.one(ana, renames(S3, b, { name: `Di${b}` }));
    // Nothing of its history has to be read for that.
    const sending = { input: (input: object) => ({ ...input, chains: new Map() }) as never };
    expect(refused(tables, add, ana, sending)).toEqual({
      id: add.id,
      status: 200,
      seq: 6,
      rev: 1,
      replay: 1,
    });
    expect(refused(tables, adds(S3), ana, sending)).toMatchObject({ reason: 'id_taken' });
  });
});

describe('a new bill', () => {
  it('may name a seat of the same request, and not one that was refused', () => {
    const tables = startedGroup(1);
    const other = uuid(3);
    const { results } = tables.send(ana, [
      adds(S2, ' '),
      adds(S3),
      puts(E, 0, bill(E, [S0, S2])),
      puts(other, 0, bill(other, [S0, S3])),
    ]);
    expect(results.map(({ status }) => status)).toEqual([422, 200, 422, 200]);
    expect(results[2]).toMatchObject({ code: 'rejected', reason: 'seat_unknown', seat: S2 });
  });

  it('names only active seats, in the split and among the payers', () => {
    const tables = startedGroup();
    tables.changeSeat(S2, { status: 'removed' });
    const inactive = { status: 422, reason: 'seat_inactive', seat: S2 };
    expect(refused(tables, puts(E, 0, bill(E, [S0, S2])))).toMatchObject(inactive);
    const paid = bill(E, [S0], { pay: [{ s: S2, a: 1_000 }] });
    expect(refused(tables, puts(E, 0, paid))).toMatchObject(inactive);
    tables.changeSeat(S2, { status: 'merged', merged_into: S1 });
    expect(refused(tables, puts(E, 0, bill(E, [S0, S2])))).toMatchObject(inactive);
    const nobody = bill(E, [S0], { pay: [{ s: S3, a: 1_000 }] });
    expect(refused(tables, puts(E, 0, nobody))).toMatchObject({ reason: 'seat_unknown', seat: S3 });
  });

  it.each(['__proto__', 'constructor'])('cannot owe under the key %s', (key) => {
    const s = JSON.parse(
      JSON.stringify(bill(E, [S0])).replace('"owed":{', `"owed":{"${key}":1,`),
    ) as object;
    expect(refused(startedGroup(), puts(E, 0, s))).toMatchObject({
      status: 422,
      reason: 'invalid',
      issues: [{ path: 'owed', code: 'seat_id' }],
    });
  });

  it('is refused with few words when it names 17,000 people', () => {
    const many = Array.from({ length: 17_000 }, (_, i) => seatNo(i));
    const map = Object.fromEntries(many.map((seat) => [seat, 1]));
    const good = bill(E, [S0]);
    const changes = [
      { owed: map },
      { split: { m: 'equal', in: { seats: many } } },
      { pay: many.map((s) => ({ s, a: 1 })) },
    ];
    for (const change of changes) {
      const answer = refused(startedGroup(), puts(E, 0, { ...good, ...change }));
      expect(answer).toMatchObject({ status: 422, reason: 'invalid' });
      expect('issues' in answer && answer.issues?.length).toBeLessThanOrEqual(20);
    }
    const strangers = many.slice(100, 300);
    const s = bill(E, strangers, { tot: 20_000 });
    expect(refused(startedGroup(), puts(E, 0, s))).toMatchObject({
      reason: 'seat_unknown',
      seat: strangers[0],
    });
  });

  it.each([
    [
      'fx',
      {
        cur0: 'EUR',
        tot0: 1,
        split0: { m: 'items', in: null },
        rate: '1.1',
        day: '2026-10-15',
      },
    ],
    ['rec', { id: uuid(7), n: 1 }],
    ['bundle', uuid(7)],
  ])('cannot pose as one made with %s', (path, value) => {
    const s = { ...bill(E, [S0]), [path]: value };
    expect(refused(startedGroup(), puts(E, 0, s))).toMatchObject({
      reason: 'invalid',
      issues: [{ path }],
    });
  });

  it('is computed again: an amount that is off by one is refused', () => {
    const s = { ...bill(E, [S0, S1]), owed: { [S0]: 501, [S1]: 499 } };
    expect(refused(startedGroup(), puts(E, 0, s))).toMatchObject({ reason: 'invalid' });
  });

  it('has no file, because none can be ready', () => {
    const s = { ...bill(E, [S0]), files: [uuid(9)] };
    expect(refused(startedGroup(), puts(E, 0, s))).toMatchObject({ reason: 'file_not_ready' });
  });

  it('cannot push a balance past the whole numbers a phone counts with', () => {
    const tables = startedGroup();
    const near = Number.MAX_SAFE_INTEGER - 499;
    tables.changeGroup({ balances: JSON.stringify({ USD: { [S0]: near, [S1]: -near } }) });
    const [first, second] = [
      puts(E, 0, bill(E, [S0, S1])),
      puts(C, 0, bill(C, [S0, S1], { tot: 998 })),
    ];
    // The refused op leaves the balances of its own request as they were.
    expect(told(tables.send(ana, [first, second]).results)).toEqual([[422, 'balance_cap'], 200]);
    expect(tables.balances()).toEqual({
      USD: { [S0]: Number.MAX_SAFE_INTEGER, [S1]: -Number.MAX_SAFE_INTEGER },
    });
    expect(refused(tables, puts(E, 0, bill(E, [S0, S1], { tot: 2 })))).toMatchObject({
      reason: 'balance_cap',
    });
  });
});

describe('an id that is in use', () => {
  it('is taken by the other kind too, and the bill and its money stay as they are', () => {
    const tables = startedGroup();
    tables.send(ana, [puts(E, 0, bill(E, [S0, S1])), comments(C, E)]);
    const other = uuid(3);
    tables.one(ana, puts(other, 0, bill(other, [S1])));
    const taken = { status: 422, code: 'rejected', reason: 'id_taken' };
    expect(refused(tables, comments(E, other))).toMatchObject(taken);
    expect(refused(tables, puts(C, 0, bill(C, [S1])))).toMatchObject(taken);
    expect(refused(tables, puts(E, 0, bill(E, [S1])))).toMatchObject(taken);
    expect(tables.balances()).toEqual({ USD: { [S0]: 500, [S1]: -500 } });
  });

  it('is taken by a deleted bill, and by an entity of another kind with the same op id', () => {
    const tables = startedGroup();
    const put = puts(E, 0, bill(E, [S1]));
    tables.one(ana, put);
    expect(refused(tables, { ...comments(E, uuid(3)), id: put.id })).toMatchObject({
      reason: 'id_taken',
    });
    tables.one(ana, op('expense.delete', { e: E, b: 1 }));
    expect(refused(tables, puts(E, 0, bill(E, [S1])))).toMatchObject({ reason: 'id_taken' });
    // The op that made it is still a replay, with the seq it had.
    expect(refused(tables, put)).toMatchObject({ status: 200, seq: 6, rev: 1, replay: 1 });
  });

  it('is free in another group and for another entity, where the op is stored of its own', () => {
    const tables = startedGroup();
    tables.send(ana, [creates(H)]);
    const put = puts(E, 0, bill(E, [S0]));
    tables.one(ana, put);
    const elsewhere = { ...puts(E, 0, bill(E, [S0]), { g: H }), id: put.id };
    const another = { ...puts(C, 0, bill(C, [S0])), id: put.id };
    for (const phoneOp of [elsewhere, another]) {
      const { results, writes } = tables.send(ana, [phoneOp]);
      expect(results[0]).toEqual({ id: put.id, status: 200, seq: writes.ops[0]?.seq, rev: 1 });
      expect(writes.ops).toHaveLength(1);
    }
  });

  it('answers another phone of the group that sends the same op as the replay it is', () => {
    const tables = startedGroup();
    const put = puts(E, 0, bill(E, [S1]));
    tables.one(ana, put);
    expect(refused(tables, put, guest())).toMatchObject({ status: 200, seq: 6, replay: 1 });
  });
});

describe('a comment', () => {
  it('belongs to a live bill, and never to itself', () => {
    const tables = startedGroup();
    tables.send(ana, [puts(E, 0, bill(E, [S1])), comments(C, E)]);
    const missing = { status: 422, reason: 'target_missing' };
    const fresh = uuid(4);
    expect(refused(tables, comments(fresh, uuid(5)))).toMatchObject(missing);
    expect(refused(tables, comments(fresh, C))).toMatchObject(missing);
    expect(refused(tables, comments(fresh, fresh))).toMatchObject({
      reason: 'invalid',
      issues: [{ path: 'on', code: 'invalid' }],
    });
    tables.one(ana, op('expense.delete', { e: E, b: 1 }));
    expect(refused(tables, comments(fresh, E))).toMatchObject(missing);
  });
});

describe('the ops of a group that is not made yet', () => {
  it('wait with it when it has to wait, and for the same time', () => {
    const E1 = uuid(41);
    const tables = startedGroup();
    const late = [creates(H), adds(S1, 'Bo', { g: H }), puts(E1, 0, bill(E1, [S0]), { g: H })];
    const full = tables.send(ana, late, { opsToday: 1_000 });
    const wait = { status: 429, code: 'daily_cap', retry_after: 86_400 };
    expect(full.results).toEqual(late.map(({ id }) => ({ id, ...wait })));
    // With one change left, the bill before it takes that.
    const first = puts(E, 0, bill(E, [S0]));
    const { results } = tables.send(ana, [first, ...late], { opsToday: 999 });
    expect(results).toEqual([
      { id: first.id, status: 200, seq: 6, rev: 1 },
      ...late.map(({ id }) => ({ id, ...wait })),
    ]);
  });

  it('are about no group when it is refused for good, or when it comes after them', () => {
    const add = adds(S1, 'Bo', { g: H });
    const bad = creates(H, { s: { ...TRIP, name: ' ' } });
    expect(startedGroup().send(ana, [bad, add]).results).toMatchObject([
      { status: 422 },
      { status: 404 },
    ]);
    const { results } = startedGroup().send(ana, [add, creates(H)], { opsToday: 1_000 });
    expect(results).toMatchObject([{ status: 404 }, { status: 429 }]);
  });
});
