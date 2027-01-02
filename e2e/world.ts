import type { Page } from '@playwright/test';
import { makePeople, type People, type Phone } from './people';
import type { Link } from './stack';

/** The session of a phone, with which another phone goes on. */
type Session = Awaited<ReturnType<Phone['context']['cookies']>>;

/** Who and what the screens show, made at the first use and kept for a whole Playwright worker. */
export type Shared = {
  robin?: Promise<Session>;
  trip?: Promise<Link>;
  bo?: Promise<Session>;
};

/** What everybody and every group of a world is called. A screen takes all names from here. */
export type Names = {
  robin: string;
  trip: string;
  bo: string;
  others: readonly [string, string];
  /** An account that one screen makes for itself, and a group of it. */
  sam: string;
  club: string;
};
/** The names that a world gives them. */
export const NAMES: Names = {
  ...{ robin: 'Robin', trip: 'Lakeside trip', bo: 'Bo' },
  others: ['Kim', 'Alex'],
  ...{ sam: 'Sam', club: 'Book club' },
};

/**
 * What a screen of the inventory is opened in. Each phone is a new one with an empty page, in the language
 * and the look of the test. Robin, Bo and the trip are the same for every screen of a Playwright worker:
 * a screen that changes them makes its own with `people`.
 */
export type World = {
  /** What they are called here. */
  names: Names;
  /** Makes people and groups of its own for a screen that changes them. */
  people: People;
  /** A phone that is not signed in. */
  visitor(): Promise<Page>;
  /** A phone of Robin, who has an account and made the trip. */
  robin(): Promise<Page>;
  /** A phone of Bo, who joined the trip without an account. */
  bo(): Promise<Page>;
  /** The link to the group with Robin, Bo and two names that nobody has taken. */
  trip(): Promise<Link>;
};

/**
 * Makes a world.
 *
 * @param open Opens a new phone, which is closed after the test.
 * @param nextInvite Gives an invite that nobody else has.
 * @param shared Where what is made once is kept. A new object makes other people.
 * @param names What they are called.
 */
export function makeWorld(
  open: () => Promise<Phone>,
  nextInvite: () => Link,
  shared: Shared,
  names: Names = NAMES,
): World {
  const people = makePeople(open, nextInvite);
  const robin = (): Promise<Session> =>
    (shared.robin ??= people.account(names.robin).then(({ context }) => context.cookies()));
  const phoneWith = async (session: Session): Promise<Phone> => {
    const phone = await open();
    await phone.context.addCookies(session);
    return phone;
  };
  const trip = (): Promise<Link> =>
    (shared.trip ??= robin().then(async (session) =>
      people.group(await phoneWith(session), {
        name: names.trip,
        seats: [names.bo, ...names.others],
      }),
    ));
  const bo = (): Promise<Session> =>
    (shared.bo ??= trip()
      .then(({ path }) => people.guest(path, names.bo))
      .then(({ context }) => context.cookies()));
  return {
    names,
    people,
    trip,
    visitor: async () => (await open()).page,
    robin: async () => {
      // A list of groups without a group would be another screen.
      await trip();
      return (await phoneWith(await robin())).page;
    },
    bo: async () => (await phoneWith(await bo())).page,
  };
}
