import type * as v from 'valibot';
import type { Session } from './auth/session';
import type { Deps } from './deps';
import type { CapName } from './limits';
import type { Membership } from './mw/member';
import type { Metric } from './mw/usage';
import type { AnonGroup } from './ports/rate-limit';

/**
 * Who may call a route: anyone; any device with a live session; a member of the group in the path; an
 * account; an account that signed in within the last 10 minutes; the owner.
 */
export type AuthLevel = 'none' | 'device' | 'member' | 'account' | 'fresh' | 'owner';

/** What a handler works with. */
export type Ctx = {
  req: Request;
  /** The parameters of the path, decoded and otherwise unchecked. */
  params: Record<string, string>;
  deps: Deps;
  /** The time of the request, the same for everything it does. */
  now: number;
  /** Who is asking; never null where the route needs a session. */
  session: Session | null;
  /** The caller's place in the group of the path; never null on a member route, null on every other. */
  member: Membership | null;
  /** The caps the route declares; no other can be taken. */
  limits: readonly CapName[];
  /**
   * The cookies the answer sets, an error's too. So a handler adds a session's cookie only after the
   * session is stored.
   */
  setCookies: string[];
  /** Lets work go on after the answer. Its failure is logged by name and code and stops nothing. */
  wait(work: Promise<unknown>): void;
  /** Counts something for the day. */
  count(metric: Metric, n?: number): void;
};

/** One route. The pipeline reads it, so a handler can skip none of the checks. */
export type RouteDef<S = unknown> = {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: `/api/${string}`;
  auth: AuthLevel;
  /** The most bytes of its body and their type; null when it takes none. */
  body: { cap: number; type: 'json' | 'octet' } | null;
  /** The group its anonymous requests are limited in. */
  prefilter?: AnonGroup;
  /** The caps its handler may take. */
  limits: readonly CapName[];
  /** The schema of its JSON body, or of its query when it takes none; built on first use, then kept. */
  schema: (() => v.GenericSchema<unknown, S>) | null;
  /** The names of the statements that an owner route runs; its database refuses every other. */
  ownerStatements?: readonly string[];
  /**
   * Answers the request. Its input is what the schema gave; without a schema it is the parsed JSON, the
   * bytes, or undefined. It is a method, so routes of any input fit one table.
   */
  handler(ctx: Ctx, input: S): Promise<Response>;
};

/** Declares a route. */
export function defineRoute<S>(def: RouteDef<S>): RouteDef<S> {
  const build = def.schema;
  if (build === null) return def;
  let schema: v.GenericSchema<unknown, S> | null = null;
  return { ...def, schema: () => (schema ??= build()) };
}
