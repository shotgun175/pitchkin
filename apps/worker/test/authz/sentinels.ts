import type { Actor } from './actors';
import { GROUPS, MEMBERS, PEOPLE, PLACES, type Person, type Place, type World } from './world';

/** The places of the ids of groups, by the digit that every id of one has. */
const digitOf = (place: Place): number => Object.keys(GROUPS).indexOf(place) + 1;

/** What finds any text and any id of a group: its word, the ids of its things and of its names. */
function tracesOf(place: Place): RegExp[] {
  const { word, letter } = GROUPS[place];
  return [
    new RegExp(word, 'i'),
    new RegExp(`0199f2a0-0000-7000-8000-[0-9a-f]0{7}${digitOf(place)}[0-9a-f]{3}`),
    new RegExp(`\\b${letter}\\d{9}\\b`),
  ];
}

/** What nobody but the device of a person may learn: its id and its secret. */
const deviceSecretsOf = ({ device, cookie }: Person<Actor | 'host' | 'claimer'>): string[] =>
  [device, cookie?.split('.')[1]].flatMap((text) => text ?? []);

/** What nobody but the person of an account may learn, on whichever device. */
const accountSecretsOf = ({
  account,
  email,
  subject,
  passkey,
  code,
  name,
  phone,
  contact,
}: Person<Actor | 'host' | 'claimer'>): string[] =>
  // Guests have the login of another in the world, only to sign in with.
  account === null
    ? []
    : [email, subject, code, name, phone, contact, ...(passkey === null ? [] : [passkey.id])];

/** The accounts whose ids somebody sees, because they have or had a name in the same group. */
function accountsSeen(world: World, actor: Actor): Set<string> {
  const { people, host, claimer } = world;
  const places = PLACES.filter((place) => MEMBERS[place].includes(actor));
  const met = places.flatMap((place) => PEOPLE[place as keyof typeof PEOPLE]);
  const seen = [...met.map((each) => people[each]), ...(places.length > 0 ? [host, claimer] : [])];
  return new Set(seen.flatMap(({ account }) => account ?? []));
}

/**
 * What a reply to somebody holds that they may not see: a text or an id of a group they are not in, and
 * anything of another person.
 *
 * @param text - All of the reply, its headers included.
 * @param free - Texts that this reply may hold for a reason of its own.
 * @param as - The person whom the request signs in or acts for, beside the one who sends it.
 */
export function leaksIn(
  world: World,
  actor: Actor,
  text: string,
  { free = [], as = null }: { free?: readonly string[]; as?: Person | null } = {},
): string[] {
  const left = free.reduce((rest, each) => rest.replaceAll(each, ''), text);
  const groups = PLACES.filter((place) => !MEMBERS[place].includes(actor));
  const found = groups.flatMap((place) =>
    tracesOf(place)
      .filter((trace) => trace.test(left))
      .map((trace) => `${place}: ${trace.exec(left)?.[0]}`),
  );

  const { people, host, claimer } = world;
  const seen = accountsSeen(world, actor);
  const accounts = new Set([people[actor].account, as?.account]);
  for (const person of [...Object.values(people), host, claimer]) {
    const secrets = person.actor === actor ? [] : deviceSecretsOf(person);
    const isMine = accounts.has(person.account);
    if (!isMine) secrets.push(...accountSecretsOf(person));
    if (!isMine && person.account !== null && !seen.has(person.account))
      secrets.push(person.account);
    for (const secret of secrets)
      if (left.includes(secret)) found.push(`${person.actor}: ${secret}`);
  }
  return [...new Set(found)];
}
