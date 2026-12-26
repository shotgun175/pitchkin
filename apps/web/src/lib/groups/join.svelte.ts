// What stands behind the screen on which somebody joins a group by its link: who they can be, what they are
// asked before anything is sent, and what is said when it did not work. The secret of the link is in the
// bodies of the two requests, and in nothing that is shown or logged.
import {
  newShortId,
  type Clock,
  type Join,
  type JoinPeekReply,
  type JoinReply,
  type OpenSeat,
  type Rng,
} from '@pitchkin/engine';
import type { App } from '../app/app.svelte.ts';
import type { Link } from '../app/links.ts';
import { askInside, call, isLost, refusal, type Api, type Refusal } from '../auth/api.ts';
import { problemIn, type Problem } from '../auth/errors.ts';
import { countKept, keptGuest, type Kept } from './kept.ts';
import { nameWarning, personNameProblem, sameName, type NameProblem } from './names.ts';

/** Who somebody wants to be in the group: a name of its list, or a new one, whose id the phone makes. */
export type Choice = { seat: OpenSeat; isNew: boolean };

/** What is known of the group behind the link. */
export type Peek =
  | { state: 'loading' | 'offline' | 'closed' }
  | { state: 'failed'; problem: Problem }
  /** `until` is the time until which a group can be brought back that was put away; null for any other. */
  | { state: 'open'; name: string; seats: readonly OpenSeat[]; until: number | null };

/** What the person is asked before the request leaves. */
export type Question = {
  choice: Choice;
  /** The name of the list that a new one could be taken for, or that it mixes alphabets. */
  doubt: { same: OpenSeat } | 'mixed' | null;
  /** The changes on this phone that go when they join as this name, the newest name first. */
  lost: readonly Kept[];
  /** How many wait for this very name. */
  waiting: number;
  /** How many were made under it and refused by the server. */
  refused: number;
  /** Until when the group can be brought back; null when it is not put away. */
  until: number | null;
};

/** Why joining did not work, for the sentence that says so. */
export type Told =
  | {
      why: 'offline' | 'lost' | 'busy' | 'full' | 'taken' | 'removed' | 'name' | 'today' | 'closed';
    }
  | { why: 'other'; problem: Problem };

/** What the screen needs. */
export type JoiningPorts = {
  app: Pick<
    App,
    | 'phase'
    | 'pending'
    | 'online'
    | 'asking'
    | 'store'
    | 'signup'
    | 'enter'
    | 'finishSignOut'
    | 'askWho'
  >;
  link: Link;
  clock: Clock;
  rng: Rng;
  locale: () => string;
};

/** A wait that is longer than this is for the end of the day, and not for the next minute. */
const SHORT = 3_600;

/** Joining one group by one link. There is one request at a time, however often somebody taps. */
export class Joining {
  private readonly p: JoiningPorts;
  private seen = $state.raw<Peek>({ state: 'loading' });
  private isPeeking = false;
  private keptHere = $state.raw<readonly Kept[]>([]);
  private asked = $state.raw<Question | null>(null);
  private said = $state.raw<Told | null>(null);
  private isBusy = $state(false);
  private place = $state<string | null>(null);
  private isIn = $state(false);
  /** The id for each new name that was typed: the same request goes out when its answer was lost. */
  private readonly ids: Record<string, string> = Object.create(null) as Record<string, string>;
  /** The new name that was typed last and could be sent. */
  private typed = $state<string | null>(null);
  private isLeft = false;

  /** Creates it; nothing is asked yet. */
  constructor(p: JoiningPorts) {
    this.p = p;
  }

  /** What is known of the group. */
  get peek(): Peek {
    return this.seen;
  }
  /** What a guest of this phone made in the group and never sent, the newest name first. */
  get kept(): readonly Kept[] {
    return this.keptHere;
  }
  /** What the person has to answer. */
  get question(): Question | null {
    return this.asked;
  }
  /** What went wrong last. */
  get told(): Told | null {
    return this.said;
  }
  /** Says that a request to join is under way. */
  get busy(): boolean {
    return this.isBusy;
  }
  /** Says that they are in the group. */
  get done(): boolean {
    return this.isIn;
  }
  /** The name that somebody with an account had in the group already, when they picked another one. */
  get ownSeat(): string | null {
    return this.place;
  }

  /** Says that a text is the new name that was tried last, for which the same request goes out again. */
  isTyped(name: string): boolean {
    return this.typed === name.trim();
  }

  /** Asks what is behind the link. While it asks again, what was there stays. */
  async look(): Promise<void> {
    if (this.isPeeking) return;
    this.isPeeking = true;
    try {
      const { id: group, secret } = this.p.link;
      if (this.seen.state !== 'open') this.seen = { state: 'loading' };
      const [answer, kept] = await Promise.all([
        call<JoinPeekReply>('POST', '/api/join/peek', { group, secret }),
        this.readKept(),
      ]);
      this.keptHere = kept;
      if (answer.ok) {
        const { name, seats } = answer.body;
        const until = 'deleted' in answer.body ? answer.body.restorable_until : null;
        this.seen = { state: 'open', name, seats, until };
      } else if (answer.code === 'not_found') this.seen = { state: 'closed' };
      // What is there still helps more than nothing.
      else if (this.seen.state !== 'open')
        this.seen =
          answer.code === 'offline'
            ? { state: 'offline' }
            : { state: 'failed', problem: problemIn(answer) };
    } finally {
      this.isPeeking = false;
    }
  }

  /** Asks whether to join as a name of the list. */
  async pick(seat: OpenSeat): Promise<void> {
    if (this.isBusy) return;
    await this.ask({ seat, isNew: false }, null);
  }

  /**
   * Joins under a new name, or asks first when there is something to ask.
   *
   * @returns What is wrong with the name, or null.
   */
  async type(typed: string): Promise<NameProblem> {
    if (this.isBusy || this.seen.state !== 'open') return null;
    const problem = personNameProblem(typed);
    if (problem !== null) return problem;
    const name = typed.trim();
    if (this.typed !== null && this.typed !== name && isWorthATry(this.said)) await this.lookAnew();
    this.typed = name;
    const { peek } = this;
    if (peek.state !== 'open') return null;
    const id = (this.ids[name] ??= newShortId(this.p.rng));
    const { seats } = peek;
    const names = seats.map((seat) => seat.name);
    const like = sameName(name, names);
    const same = seats.find((seat) => seat.name === like);
    const isMixed = nameWarning(name, names) === 'mixed';
    const doubt = same !== undefined ? { same } : isMixed ? ('mixed' as const) : null;
    const choice = { seat: { id, name }, isNew: true };
    const question = await this.ask(choice, doubt);
    if (question !== null && !needsAnswer(question)) await this.join();
    return null;
  }

  /** Asks once more who is in the group: the last name may be by now, and another one is another person. */
  private async lookAnew(): Promise<void> {
    this.isBusy = true;
    try {
      await this.look();
    } finally {
      this.isBusy = false;
    }
  }

  /** Answers that the person is the one of the list whose name they typed. */
  async isSame(): Promise<void> {
    const doubt = this.asked?.doubt;
    if (this.isBusy || doubt == null || doubt === 'mixed') return;
    await this.goOn({ seat: doubt.same, isNew: false });
  }

  /** Answers that the new name is meant as it is. */
  async isAnother(): Promise<void> {
    if (this.isBusy || this.asked?.doubt == null) return;
    await this.goOn(this.asked.choice);
  }

  /** Stays with the name under which the last changes were made, instead of losing them. */
  async keep(): Promise<void> {
    const seat = this.keeper;
    if (this.isBusy || seat === null) return;
    await this.goOn({ seat, isNew: false });
  }

  /** The name under which the newest changes that would go were made, while it is free. */
  get keeper(): OpenSeat | null {
    for (const { seat } of this.asked?.lost ?? []) {
      const name = this.nameOf(seat);
      if (name !== null) return { id: seat, name };
    }
    return null;
  }

  /** The name of the list with an id; null when it is not free any more. */
  nameOf(id: string): string | null {
    if (this.seen.state !== 'open') return null;
    return this.seen.seats.find((seat) => seat.id === id)?.name ?? null;
  }

  /** Puts the question away, and what went wrong with it. */
  cancel(): void {
    if (this.isBusy) return;
    this.asked = null;
    this.said = null;
  }

  /**
   * Joins as the question says. The same request goes out again when its answer was lost, and that does no
   * harm: whoever is in the group as that name already gets the same answer.
   */
  async join(): Promise<void> {
    const question = this.asked;
    if (this.isBusy || question === null) return;
    this.isBusy = true;
    this.said = null;
    try {
      if (!this.p.app.online) {
        this.said = { why: 'offline' };
        return;
      }
      // Somebody may have typed in another tab since the question was shown.
      const now = await this.questionOf(question.choice, question.doubt);
      const known = idsOf(question);
      if (idsOf(now).some((id) => !known.includes(id))) {
        this.asked = now;
        return;
      }
      await this.hear(question, await this.send(question));
    } finally {
      this.isBusy = false;
    }
  }

  /** Is called when the screen is left: nobody goes on asking whether a lost request worked. */
  leave(): void {
    this.isLeft = true;
    if (this.p.app.asking && !this.isIn) this.p.app.askWho();
  }

  /** Goes on with a choice: at once if there is nothing more to ask, or with the next question. */
  private async goOn(choice: Choice): Promise<void> {
    const question = await this.ask(choice, null);
    if (question !== null && question.lost.length === 0 && question.until === null)
      await this.join();
  }

  /** Shows what there is to ask about a choice. */
  private async ask(choice: Choice, doubt: Question['doubt']): Promise<Question | null> {
    this.said = null;
    const question = await this.questionOf(choice, doubt);
    if (this.isLeft || this.isBusy) return null;
    this.asked = question;
    return question;
  }

  /** Works out what there is to ask. */
  private async questionOf(choice: Choice, doubt: Question['doubt']): Promise<Question> {
    const kept = await this.readKept();
    this.keptHere = kept;
    const isTheirs = ({ seat }: Kept): boolean => seat === choice.seat.id;
    return {
      choice,
      doubt,
      lost: kept.filter((each) => !isTheirs(each)),
      ...countKept(kept.find(isTheirs)),
      until: this.seen.state === 'open' ? this.seen.until : null,
    };
  }

  /** Reads what a guest made in this group and never sent. After a sign-out that waits nothing is left of it. */
  private async readKept(): Promise<Kept[]> {
    const { app, link } = this.p;
    if (app.pending) return [];
    // A store that does not answer has the app say so by itself.
    const items = await app.store.outbox().catch(() => []);
    const last = ({ items: made }: Kept): number => made.at(-1)?.n ?? 0;
    return keptGuest(items)
      .filter(({ g }) => g === link.id)
      .sort((a, b) => last(b) - last(a));
  }

  /** Sends the request through the app's one way in. */
  private async send({ choice, until, ...question }: Question): Promise<Api<JoinReply>> {
    const { app, link, locale } = this.p;
    if (!(await app.finishSignOut().catch(() => false))) return refusal('signing_out');
    const { seat, isNew } = choice;
    const body: Join = {
      group: link.id,
      secret: link.secret,
      ...(isNew ? { newSeat: seat } : { seat: seat.id }),
      ...(until === null ? {} : { restore: true }),
      locale: locale(),
    };
    const ids = question.lost.flatMap(({ items }) => items.map(({ id }) => id));
    return askInside(
      (ask) => app.enter(ask, ids),
      () => call<JoinReply>('POST', '/api/join', body),
    );
  }

  /** Takes the answer in. */
  private async hear(question: Question, answer: Api<JoinReply>): Promise<void> {
    const { choice } = question;
    if (answer.ok) {
      const { seat, me } = answer.body;
      // A guest who typed the name they have there already gets their own place, and expects no other.
      if (me.account !== null && seat !== choice.seat.id) this.place = seat;
      this.asked = null;
      this.isIn = true;
      // A sign-up that waits holds a name, an address and the secret of an invite, and somebody else may be here
      // now. Whoever is in is not kept waiting for it.
      void this.p.app.signup.clear().catch(() => undefined);
      return;
    }
    if (answer.code === 'conflict') {
      await this.askAnew(question);
      return;
    }
    const told = toldOf(answer);
    if (['taken', 'removed', 'full', 'name', 'closed'].includes(told.why)) {
      // The question was about something that is no longer so.
      this.asked = null;
      if (told.why === 'closed') this.seen = { state: 'closed' };
      else if (told.why !== 'name') await this.look();
    }
    this.said = told;
  }

  /**
   * Asks again after the group was put away while the person was looking at it: to bring it back is another
   * thing than to join. The question goes and comes back, so that no second tap answers it unread.
   */
  private async askAnew({ choice, doubt, until }: Question): Promise<void> {
    this.asked = null;
    await this.look();
    if (this.seen.state !== 'open') return;
    this.asked = await this.questionOf(choice, doubt);
    if (this.seen.until === until) this.said = { why: 'busy' };
  }
}

/** The ids of the changes that a question is about. */
const idsOf = ({ lost }: Question): string[] =>
  lost.flatMap(({ items }) => items.map(({ id }) => id));

/**
 * Says whether the person has to answer something first. A new name that nothing speaks against needs no
 * question: they have just typed it, and nothing is lost by it.
 */
export const needsAnswer = ({ choice, doubt, lost, until }: Question): boolean =>
  !choice.isNew || doubt !== null || lost.length > 0 || until !== null;

/** Says that the very same request is worth another try. */
export const isWorthATry = (told: Told | null): boolean =>
  told !== null && ['offline', 'lost', 'busy'].includes(told.why);

/** Finds what to say of a refusal. */
function toldOf(answer: Refusal): Told {
  const { code, reason, retryAfter } = answer;
  if (reason === 'seat_taken') return { why: 'taken' };
  if (reason === 'seat_inactive') return { why: 'removed' };
  if (reason === 'seat_cap') return { why: 'full' };
  if (code === 'name_invalid') return { why: 'name' };
  if (code === 'not_found') return { why: 'closed' };
  if (code === 'busy') return { why: 'busy' };
  if (code === 'rate_limited' && (retryAfter ?? 0) > SHORT) return { why: 'today' };
  if (isLost(code)) return { why: 'lost' };
  return { why: 'other', problem: problemIn(answer) };
}
