import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  emailVerified,
  type Fb,
  type FirebaseClient,
  type Login,
} from '../../../src/lib/auth/firebase';
import { PasswordSignup } from '../../../src/lib/auth/signup';
import type { Lock } from '../../../src/lib/sync';
import { FakeSettings, FakeSignups } from './fakes';
import { subjectOf } from './google';
import { tokenOf } from './web';

// A sign-up can go wrong in one way that nobody can repair: the login of an account is deleted. So this
// walks through every state that two tabs, another phone, the sign-in service and the server can get into,
// in whatever order things happen and whichever answer is lost, each state once, and looks after each step
// whether an account has lost its login.
//
// Every request stops at a gate, and the walk says what becomes of it. One thing is left out: a request
// to delete a login that arrives after the phone has long given it up.

vi.mock('../../../src/lib/auth/password', () => ({
  checkPassword: () => 'ok',
  breached: () => Promise.resolve(false),
}));

const INPUT = {
  invite: { id: 'invite-1', secret: 'the-secret-of-the-link' },
  name: 'Ana',
  email: 'ana@example.com',
  password: 'four words nobody knows',
};

/** A fault that the walk must find. */
type Fault = 'cancel_without_token' | 'invite_first' | 'no_second_look' | 'no_lock' | null;
type Beginning = {
  login: 'none' | 'open' | 'confirmed';
  hasAccount: boolean;
  invite: 'good' | 'used';
};
/** A sign-up on its way through the server, by the login that its token names. */
type Post = { uid: string; phase: 'sent' | 'looked' | 'answered'; code: string | null };
/** A request that waits for the walk; each entry of `ways` is something that can become of it. */
type Gate = { name: string; ways: Record<string, () => void>; post?: Post };
type Tab = {
  signup: PasswordSignup;
  /** What the person asked for last, until that is done, with all that it heard so far. */
  op: { name: string; heard: string[]; disk: string } | null;
  gate: Gate | null;
  hasLock: boolean;
  /** By this its requests are told from those of the other tab; it goes out as the language. */
  name: string;
};

const token = (uid: string, isVerified: boolean): string =>
  tokenOf({ sub: uid, email_verified: isVerified });
/** Lets everything run that waits for nothing. */
const settle = (): Promise<void> => new Promise((done) => setImmediate(done));
const NEVER = new Promise<never>(() => undefined);

class World {
  private readonly fault: Fault;
  private user: { uid: string; isVerified: boolean } | null = null;
  private readonly accounts = new Set<string>();
  private invite: 'good' | 'used' | 'revoked';
  private readonly disk = new FakeSignups();
  private readonly tabs: Tab[] = [];
  /** Requests that no phone waits for any more, and that the server may still do. */
  private late: Post[] = [];
  private logins = 0;
  private starts = 0;
  private opened = 0;
  /** What came of it, for a look at whether the walk went anywhere. */
  readonly ends: string[] = [];

  constructor(first: Beginning, fault: Fault) {
    this.fault = fault;
    this.invite = first.invite;
    if (first.login !== 'none') {
      const uid = this.newLogin();
      this.user = { uid, isVerified: first.login === 'confirmed' };
      if (first.hasAccount) this.accounts.add(uid);
    }
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => this.send(String(init.body)));
    for (let i = 0; i < 2; i += 1) this.tabs.push(this.open());
  }

  /** Says whether an account has lost its login, and nobody can open it any more. */
  get isBroken(): boolean {
    return [...this.accounts].some((uid) => uid !== this.user?.uid);
  }

  /** All that matters for what can happen from here on. */
  get key(): string {
    const { user, invite, late, starts, logins } = this;
    const tabs = this.tabs.map(({ signup, op, gate, hasLock }) => {
      const login = signup['login'];
      return [
        login && [login.uid, emailVerified(login.idToken)],
        op,
        gate && [gate.name, gate.post],
        hasLock,
      ];
    });
    // Which of the two tabs is which makes no difference.
    const pair = tabs.map((tab) => JSON.stringify(tab)).sort();
    return JSON.stringify([
      user,
      [...this.accounts],
      invite,
      late,
      starts,
      logins,
      this.kept,
      pair,
    ]);
  }

  /** What can happen now. */
  get events(): string[] {
    const events: string[] = [];
    // What somebody asks for in the other tab meanwhile waits for the lock, which is the same as asking a
    // moment later. That the lock is there at all is what the walk without one is for.
    const isFree = this.fault === 'no_lock' || !this.tabs.some(({ hasLock }) => hasLock);
    this.tabs.forEach(({ signup, op, gate }, i) => {
      if (op === null) {
        if (signup['login'] !== null) events.push(`close ${i}`);
        if (!isFree) return;
        if (this.starts < 2) events.push(`start ${i}`);
        events.push(`tap ${i}`, `cancel ${i}`);
      } else events.push(`close ${i}`);
      for (const way of Object.keys(gate?.ways ?? {})) events.push(`${way} ${i}`);
    });
    this.late.forEach((_, i) => events.push(`arrive ${i}`, `vanish ${i}`));
    if (this.user?.isVerified === false) events.push('confirm');
    if (this.invite === 'good') events.push('revoke');
    if (this.user?.isVerified && !this.accounts.has(this.user.uid) && !this.isDeleting) {
      events.push('other');
      if (this.invite === 'good') events.push('other-same-invite');
    }
    return events;
  }

  /** Lets something happen, and all that follows from it at once. */
  async happen(event: string): Promise<void> {
    const [what = '', n = '0'] = event.split(' ');
    const i = Number.parseInt(n, 10);
    const tab = this.tabs[i] as Tab;
    const { user } = this;
    if (what === 'start') {
      this.starts += 1;
      this.ask(tab, what, () => tab.signup.start(INPUT));
    } else if (what === 'tap') this.ask(tab, what, () => tab.signup.tapped(INPUT.password));
    else if (what === 'cancel') this.ask(tab, what, () => tab.signup.cancel());
    else if (what === 'close') this.close(i);
    else if (what === 'arrive') this.serve(this.late[i] as Post);
    else if (what === 'vanish') this.late.splice(i, 1);
    else if (what === 'confirm') this.user = user && { ...user, isVerified: true };
    else if (what === 'revoke') this.invite = 'revoked';
    else if (what.startsWith('other') && user !== null) {
      this.accounts.add(user.uid);
      if (what === 'other-same-invite') this.invite = 'used';
    } else tab.gate?.ways[what]?.();
    // Two late requests that are alike do no more than one.
    const late = this.late.filter(({ phase }) => phase !== 'answered');
    this.late = [...new Map(late.map((post) => [`${post.uid} ${post.phase}`, post])).values()];
    await settle();
  }

  /** The sign-up on the disk, as far as it matters. */
  private get kept(): string {
    const { kept } = this.disk;
    return kept === null ? '' : `${kept.uid} ${kept.made} ${kept.sent}`;
  }

  /**
   * Says whether a phone is about to delete a login because it heard that there is no account. Another
   * phone that finishes the sign-up in that moment is more than anybody can see from here.
   */
  private get isDeleting(): boolean {
    return this.tabs.some(
      ({ op, gate }) =>
        op !== null &&
        (gate?.post?.code === 'invite_invalid' ||
          op.heard.at(-1) === 'post invite_invalid' ||
          (op.name === 'cancel' && op.heard.length > 0)),
    );
  }

  private newLogin(): string {
    this.logins += 1;
    return `uid-${this.logins}`;
  }

  private open(): Tab {
    this.opened += 1;
    const settings = new FakeSettings();
    const name = `tab-${this.opened}`;
    const tab: Partial<Tab> = { op: null, gate: null, hasLock: false, name };
    tab.signup = new PasswordSignup({
      enter: (ask) => ask(),
      firebase: this.google(tab as Tab),
      finishSignOut: () => Promise.resolve(true),
      state: () => this.disk,
      settings: () => settings,
      clock: testClock(TEST_EPOCH),
      locale: () => name,
      lock: this.lockOf(tab as Tab),
    });
    return tab as Tab;
  }

  /** The lock between the tabs. Nothing is asked for while the other tab has it, so nobody ever waits. */
  private lockOf(tab: Tab): Lock {
    return {
      run: async (_, fn) => {
        tab.hasLock = true;
        if (tab.op !== null) tab.op.disk = this.kept;
        try {
          return await fn();
        } finally {
          tab.hasLock = false;
        }
      },
    };
  }

  private ask(tab: Tab, name: string, fn: () => Promise<unknown>): void {
    tab.op = { name, heard: [], disk: '' };
    void fn().then((step) => {
      const { at, codes } = (step ?? { at: 'canceled' }) as { at: string; codes?: string[] };
      this.ends.push(codes === undefined ? at : 'codes');
      tab.op = null;
    });
  }

  /** Closes a tab in the middle of whatever it does, and opens the app anew. */
  private close(i: number): void {
    const tab = this.tabs[i] as Tab;
    const { post } = tab.gate ?? {};
    if (post !== undefined && post.phase !== 'answered') this.late.push(post);
    this.tabs[i] = this.open();
  }

  /** Stops a request until the walk says what becomes of it. */
  private stop<T>(tab: Tab, name: string, ways: Record<string, () => T>): Promise<T> {
    // What a closed tab still does reaches nobody.
    if (!this.tabs.includes(tab)) return NEVER;
    return new Promise((done) => {
      const entries = Object.entries(ways).map(([way, fn]) => [
        way,
        () => {
          const answer = fn();
          tab.gate = null;
          const { ok } = answer as { ok?: boolean };
          tab.op?.heard.push(`${name} ${ok === true ? 'ok' : way}`);
          done(answer);
        },
      ]);
      tab.gate = { name, ways: Object.fromEntries(entries) as Gate['ways'] };
    });
  }

  /** The sign-in service, for one tab. */
  private google(tab: Tab): FirebaseClient {
    const lost = <T>(): Fb<T> => ({ ok: false, code: 'firebase_offline' });
    const login = (seesIt = true): Fb<Login> => {
      const { uid, isVerified } = this.user as { uid: string; isVerified: boolean };
      return {
        ok: true,
        value: { uid, idToken: token(uid, isVerified && seesIt), refreshToken: uid },
      };
    };
    const signUp = (): Fb<Login> => {
      if (this.user !== null) return { ok: false, code: 'email_exists' };
      this.user = { uid: this.newLogin(), isVerified: false };
      return login();
    };
    const say = (fn: () => Fb<Login>): (() => Fb<Login>) => fn;
    return {
      signUp: () =>
        this.stop(tab, 'signUp', {
          answer: signUp,
          'lose-answer': () => {
            signUp();
            return lost();
          },
          lose: say(lost),
        }),
      signIn: () =>
        this.stop(tab, 'signIn', {
          answer: () => (this.user === null ? { ok: false, code: 'wrong_login' } : login()),
          lose: say(lost),
        }),
      refresh: (uid) =>
        this.stop(tab, 'refresh', {
          answer: () =>
            this.user?.uid === uid
              ? login(this.fault !== 'cancel_without_token' || tab.op?.name !== 'cancel')
              : { ok: false, code: 'login_gone' },
          lose: say(lost),
        }),
      sendVerification: () => Promise.resolve({ ok: true, value: true }),
      remove: (idToken) =>
        this.stop<Fb<true>>(tab, 'remove', {
          answer: () => {
            if (this.user?.uid === subjectOf(idToken)) this.user = null;
            return { ok: true, value: true };
          },
          lose: lost,
        }),
    };
  }

  /** Does the next part of a sign-up on the server. */
  private serve(post: Post): void {
    const { fault } = this;
    const hasAccount = (): boolean => this.accounts.has(post.uid);
    const isGood = this.invite === 'good';
    const answer = (code: string): void => {
      post.phase = 'answered';
      post.code = code;
    };
    if (post.phase === 'sent') {
      if (fault === 'invite_first' && !isGood) answer('invite_invalid');
      else if (hasAccount()) answer('conflict');
      else if (!isGood) answer('invite_invalid');
      else post.phase = 'looked';
    } else if (post.phase === 'looked') {
      // The write is refused when somebody was faster, and then the server looks once more.
      if (hasAccount()) answer(fault === 'no_second_look' ? 'invite_invalid' : 'conflict');
      else if (!isGood) answer('invite_invalid');
      else {
        this.accounts.add(post.uid);
        this.invite = 'used';
        answer('ok');
      }
    }
  }

  /** Our own server. */
  private send(body: string): Promise<Response> {
    const { idToken, locale } = JSON.parse(body) as { idToken: string; locale: string };
    const tab = this.tabs.find(({ name }) => name === locale) as Tab;
    if (!emailVerified(idToken)) throw new Error('an email that is not confirmed was sent');
    const post: Post = { uid: subjectOf(idToken), phase: 'sent', code: null };
    return new Promise((done, fail) => {
      const hear = (code: string): void => {
        tab.gate = null;
        tab.op?.heard.push(`post ${code}`);
        if (code === 'lost') fail(new TypeError('failed'));
        else done(answerOf(code));
      };
      const gate: Gate = { name: 'post', ways: {}, post };
      /** What can become of it depends on how far it came. */
      const next = (): void => {
        const lose = (): void => {
          if (post.phase !== 'answered') this.late.push(post);
          hear('lost');
        };
        const serve = (): void => {
          this.serve(post);
          next();
        };
        gate.ways =
          post.phase === 'answered'
            ? { hear: () => hear(post.code ?? ''), lose }
            : { serve, lose, busy: () => hear('busy'), 'old-token': () => hear('token_invalid') };
      };
      next();
      tab.gate = gate;
    });
  }
}

/** An answer of our own server, as much of it as the app reads. */
function answerOf(code: string): Response {
  const isGood = code === 'ok';
  const answer = {
    status: isGood ? 200 : 409,
    headers: {
      get: (name: string) =>
        name !== 'Content-Type' ? null : isGood ? 'application/json' : 'application/problem+json',
    },
    text: () =>
      Promise.resolve(
        JSON.stringify(isGood ? { codes: ['one'], account: { id: 'a', name: 'Ana' } } : { code }),
      ),
  };
  return answer as unknown as Response;
}

/** Walks through all states from a beginning, the nearest first, until one of them is broken. */
async function walk(
  first: Beginning,
  fault: Fault = null,
): Promise<{ states: number; broken: string[] | null; ends: Set<string> }> {
  const seen = new Set<string>();
  const ends = new Set<string>();
  const paths: string[][] = [[]];
  for (const path of paths) {
    let world = await replay(first, fault, path);
    for (const event of world.events) {
      world = await replay(first, fault, path);
      await world.happen(event);
      world.ends.forEach((end) => ends.add(end));
      if (world.isBroken) return { states: seen.size, broken: [...path, event], ends };
      const { key } = world;
      if (!seen.has(key)) {
        seen.add(key);
        paths.push([...path, event]);
      }
    }
  }
  return { states: seen.size, broken: null, ends };
}

/** Lets a list of events happen from the beginning. */
async function replay(first: Beginning, fault: Fault, path: string[]): Promise<World> {
  const world = new World(first, fault);
  for (const event of path) await world.happen(event);
  return world;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const NEW: Beginning = { login: 'none', hasAccount: false, invite: 'good' };

describe('whatever happens in whatever order', () => {
  // A walk that finds nothing must have been somewhere, so the least number of states is written down.
  it.each<[string, Beginning, number]>([
    ['no login', NEW, 9_000],
    ['an account and a good invite', { login: 'confirmed', hasAccount: true, invite: 'good' }, 400],
    ['an account and a used invite', { login: 'confirmed', hasAccount: true, invite: 'used' }, 200],
    ['a login without an account', { login: 'open', hasAccount: false, invite: 'good' }, 5_000],
  ])(
    'no account loses its login, beginning with %s',
    async (_, first, least) => {
      const { states, broken, ends } = await walk(first);
      expect(broken).toBeNull();
      expect(states).toBeGreaterThan(least);
      const all = ['canceled', 'stopped', 'verify'];
      expect([...ends].sort()).toEqual(
        first.hasAccount ? all : ['canceled', 'codes', 'stopped', 'verify'],
      );
    },
    300_000,
  );
});

describe('the walk finds', () => {
  it.each<[string, Fault]>([
    ['a phone that cancels without a token that says the email is open', 'cancel_without_token'],
    ['a server that looks at the invite first', 'invite_first'],
    ['a server that does not look twice when somebody was faster', 'no_second_look'],
    ['two tabs that do not wait for each other', 'no_lock'],
  ])(
    '%s',
    async (_, fault) => {
      const { broken } = await walk(NEW, fault);
      expect(broken).not.toBeNull();
    },
    300_000,
  );
});
