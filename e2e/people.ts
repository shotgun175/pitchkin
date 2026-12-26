import { expect, type APIResponse, type BrowserContext, type Page } from '@playwright/test';
import {
  newEntityId,
  newShortId,
  type JoinPeekReply,
  type PhoneOp,
  type SignupReply,
  type SyncReply,
  type SyncRequest,
} from '@pitchkin/engine';
import { clock } from './ports/clock';
import { rng } from './ports/rng';
import { appPort, EMULATOR, type Link } from './stack';

/** A phone: a browser context of its own, and a page in it that has opened nothing yet. */
export type Phone = { context: BrowserContext; page: Page };

/** What makes people and groups for a test. All of it goes through the API, as from a phone. */
export type People = {
  /** An invite that nobody has used. */
  invite(): Promise<Link>;
  /** A new person with a password, signed in on a new phone. */
  account(name: string): Promise<Phone & { id: string; email: string; password: string }>;
  /** A person without an account who joins a group on a new phone: as this name of it, or as a new one. */
  guest(groupPath: string, name: string): Promise<Phone>;
  /** Joins one more group by its link on a phone that is there, whoever is signed in on it. */
  join(context: BrowserContext, groupPath: string, name: string): Promise<void>;
  /** Signs a person in on a phone. */
  signIn(context: BrowserContext, who: { email: string; password: string }): Promise<void>;
  /** A group that an account makes. The seats are the names of the others; its own is in the group too. */
  group(
    owner: Pick<Phone, 'context'>,
    o: { name: string; seats: readonly string[] },
  ): Promise<Link>;
  /** The link in the newest email of a kind to an address. It waits a while for the first one. */
  mailLink(email: string, kind: 'VERIFY_EMAIL' | 'PASSWORD_RESET'): Promise<string>;
  /** Asks the API with the session of a phone. */
  api(context: BrowserContext, method: string, path: string, body?: unknown): Promise<APIResponse>;
  /**
   * Sends up to 50 changes with the session of a phone. The answer says in `results` what became of each. A
   * change with a base revision `b` needs `ep` too: 1 in a group that was never restored.
   */
  sendOps(context: BrowserContext, ops: readonly PhoneOp[]): Promise<SyncReply>;
};

/** The address of the app and the API. */
export const ORIGIN = `http://localhost:${appPort()}`;
/** The route by which the Worker asks a service on the internet about a password. */
export const PWNED_RANGE = '/api/auth/pwned-range';
const OPS_PER_REQUEST = 50;
const GROUP_PATH = /^\/g\/([0-9a-f-]{36})#([\w-]{22})$/;
/** What a phone sends that knows nothing yet. */
const FIRST_SYNC: SyncRequest = {
  tag: null,
  account: null,
  cursors: {},
  account_seq: null,
  account_rev: null,
  client_version: '1.0.0',
  ops: [],
  diag: null,
};

/** Random letters and digits, as a secret of a link is made of. */
export const randomText = (bytes: number): string =>
  Buffer.from(rng.fill(new Uint8Array(bytes))).toString('base64url');

/** Asks the API. The Worker takes a change only from its own origin, which the browser would say. */
async function api(
  context: BrowserContext,
  method: string,
  path: string,
  body?: unknown,
): Promise<APIResponse> {
  if (path === PWNED_RANGE) throw new Error(`${PWNED_RANGE} would leave this machine`);
  return context.request.fetch(`${ORIGIN}${path}`, {
    method,
    headers: { Origin: ORIGIN },
    ...(body === undefined ? {} : { data: body }),
  });
}

/** Asks the API for something that has to work. An error says the code of the answer and nothing else of it. */
async function ask<T>(context: BrowserContext, path: string, body: unknown): Promise<T> {
  const answer = await api(context, 'POST', path, body);
  const data = (await answer.json().catch(() => null)) as T & { code?: unknown };
  if (!answer.ok()) throw new Error(`${path} answered ${answer.status()} ${String(data?.code)}`);
  return data;
}

/** Asks the sign-in emulator. */
async function askEmulator<T>(path: string, body?: object): Promise<T> {
  const answer = await fetch(`${EMULATOR}${path}`, {
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    // The emulator takes this word for its administrator.
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
  });
  if (!answer.ok) throw new Error(`the sign-in emulator answered ${answer.status} for ${path}`);
  return (await answer.json()) as T;
}

/** Makes a login with a verified address and no account of Pitchkin, and gives a token of it. */
export async function makeLogin(email: string, password: string): Promise<string> {
  const accounts = '/identitytoolkit.googleapis.com/v1';
  const { localId } = await askEmulator<{ localId: string }>(
    `${accounts}/projects/demo-pitchkin/accounts`,
    { email, password },
  );
  await askEmulator(`${accounts}/projects/demo-pitchkin/accounts:update`, {
    localId,
    emailVerified: true,
  });
  return tokenOf({ email, password });
}

/** Signs in to the emulator, and gives the token that the API wants to see. */
async function tokenOf({ email, password }: { email: string; password: string }): Promise<string> {
  const path = '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=local';
  const login = { email, password, returnSecureToken: true };
  return (await askEmulator<{ idToken: string }>(path, login)).idToken;
}

/** Joins a group as this name of it, or as a new one. */
async function join(context: BrowserContext, groupPath: string, name: string): Promise<void> {
  const [, group, secret] = GROUP_PATH.exec(groupPath) ?? [];
  if (group === undefined) throw new Error('not the path of a link to a group');
  const link = { group, secret };
  const { seats } = await ask<JoinPeekReply>(context, '/api/join/peek', link);
  const seat = seats.find((each) => each.name === name)?.id;
  await ask(context, '/api/join', {
    ...link,
    ...(seat === undefined ? { newSeat: { id: newShortId(rng), name } } : { seat }),
    locale: 'en',
  });
}

/** Finds the link of the newest email. The emulator keeps them all, in the order they were sent. */
async function mailLink(email: string, kind: string): Promise<string> {
  type Mail = { email: string; requestType: string; oobLink: string };
  let link: string | undefined;
  const look = async (): Promise<boolean> => {
    const path = '/emulator/v1/projects/demo-pitchkin/oobCodes';
    const { oobCodes } = await askEmulator<{ oobCodes: Mail[] }>(path);
    const wanted = email.toLowerCase();
    link = oobCodes.findLast((mail) => mail.email === wanted && mail.requestType === kind)?.oobLink;
    return link !== undefined;
  };
  await expect.poll(look, { message: `an email of the kind ${kind}`, timeout: 10_000 }).toBe(true);
  return link ?? '';
}

/** Sends changes as a phone does: with the name of the device and the account that the last reply told it. */
async function sendOps(context: BrowserContext, ops: readonly PhoneOp[]): Promise<SyncReply> {
  const { me } = await ask<SyncReply>(context, '/api/sync', FIRST_SYNC);
  return ask<SyncReply>(context, '/api/sync', {
    ...FIRST_SYNC,
    tag: me.tag,
    account: me.account,
    ops: [...ops],
  } satisfies SyncRequest);
}

/** Makes a group with all its names, however many requests that takes. */
async function makeGroup(
  { context }: Pick<Phone, 'context'>,
  { name, seats }: { name: string; seats: readonly string[] },
): Promise<Link> {
  const { account } = await ask<SyncReply>(context, '/api/sync', FIRST_SYNC);
  const own = account?.set?.profile.name;
  if (own === undefined) throw new Error('only a phone with an account makes a group');
  const [g, link] = [newEntityId(clock, rng), randomText(16)];
  const base = (): { id: string; g: string; at: number } => ({
    id: newEntityId(clock, rng),
    g,
    at: clock.now(),
  });
  const ops: PhoneOp[] = [
    {
      ...base(),
      k: 'group.create',
      s: { name, t: 'other', cur: 'USD', simp: 0 },
      create: { kind: 'group', seat: { id: newShortId(rng), name: own }, link },
    },
    ...seats.map((seat): PhoneOp => ({
      ...base(),
      k: 'seat.add',
      e: newShortId(rng),
      s: { name: seat, st: 'active' },
    })),
  ];
  for (let from = 0; from < ops.length; from += OPS_PER_REQUEST) {
    const { results } = await sendOps(context, ops.slice(from, from + OPS_PER_REQUEST));
    const refused = results.find(({ status }) => status !== 200);
    if (refused !== undefined)
      throw new Error(`the group was refused: ${refused.status} ${JSON.stringify(refused)}`);
  }
  return { id: g, secret: link, path: `/g/${g}#${link}` };
}

/**
 * Puts the helpers together.
 *
 * @param open Opens a new phone, which is closed after the test.
 * @param nextInvite Gives an invite that nobody else has.
 */
export function makePeople(open: () => Promise<Phone>, nextInvite: () => Link): People {
  return {
    api,
    sendOps,
    mailLink,
    group: makeGroup,
    invite: () => Promise.resolve(nextInvite()),
    account: async (name) => {
      const email = `person-${randomText(9).toLowerCase()}@example.com`;
      const password = randomText(18);
      const idToken = await makeLogin(email, password);
      const { id, secret } = nextInvite();
      const phone = await open();
      const { account } = await ask<SignupReply>(phone.context, '/api/auth/signup', {
        invite: { id, secret },
        idToken,
        displayName: name,
        locale: 'en',
      });
      return { ...phone, id: account.id, email, password };
    },
    guest: async (groupPath, name) => {
      const phone = await open();
      await join(phone.context, groupPath, name);
      return phone;
    },
    join,
    signIn: async (context, who) => {
      await ask(context, '/api/auth/signin', { idToken: await tokenOf(who), locale: 'en' });
    },
  };
}
