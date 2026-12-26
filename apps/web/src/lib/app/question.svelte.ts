import type { JoinReply, SessionReply } from '@pitchkin/engine';
import type { SyncClient } from '../sync';
import type { AppPorts } from './app.svelte';
import { AppError } from './error';
import { isHeld, lockWithin } from './lock';
import type { Look } from './look';

/** What a request that can change who is here came back with. */
export type Entry = { ok: true; body: JoinReply | SessionReply } | { ok: false; code: string };

/**
 * The lock of a tab that asked for something that can change who is here and has no answer to go by. No
 * other tab starts a round for a while then: the old session may be over, and a round would empty the phone.
 */
const ASKING = 'pitchkin-asking';
/** How long the server keeps the old session's place for an answer that was lost. */
const PLACE = 600_000;
/**
 * How long another tab waits for the answer to that question. The tab that asked may sleep for days, and
 * what is typed here must not wait for it.
 */
const HEED = 120_000;
/** After these answers nobody can say whether the request did its work. */
export const LOST: readonly string[] = [
  'offline',
  'blocked',
  'ended',
  'internal',
  'unknown',
  'quota_exhausted',
];

/** What the question of who is here needs of the app. */
export type QuestionPorts = Pick<AppPorts, 'after' | 'clock' | 'hold' | 'limit'> & {
  client: () => SyncClient;
  /** Whether the client has something to ask still, as the store says. */
  asked: () => Promise<boolean>;
  look: () => Promise<Look>;
  /** Does something that may change who is here, and lets the store wait for it. */
  work: <T>(fn: (before: Look) => Promise<T>) => Promise<T>;
  /** Lets no round start. */
  stop: () => void;
  /** Lets rounds start again, and one at once when it matters who is here. */
  goOn: (isNews: boolean) => void;
  /** Takes note of what is given up if the request works, before it leaves; gives what takes that back. */
  gives: (ids: readonly string[]) => Promise<() => void>;
  /** Takes note that somebody came, before it is stored who. */
  came: () => void;
  /** Shows the app to whoever came. */
  welcome: (before: Look) => Promise<void>;
  /** Takes note that the person left the question, so that it is open who is here. */
  left: () => void;
  /** Takes note of an error of the store. */
  failed: (error: unknown) => void;
};

/** The question of who is here: while it is open nobody types, and no round asks the server in its own way. */
export class Question {
  private readonly p: QuestionPorts;
  /** Says that a request that can change who is here is on its way, or that its answer was lost. */
  private isAsking = $state(false);
  /** Ends the question of who is here for the other tabs. */
  private endQuestion: (() => void) | null = null;
  /** Takes the end back that a question has by itself. */
  private keepQuestion: (() => void) | null = null;
  private isEntering = false;
  private isNoted = false;
  /** Since when another tab has had a question open, as far as this one saw. */
  private heedsSince: number | null = null;
  /** Says that the person left the screen that asks while the answer was on its way. */
  private hasLeft = false;

  /** Creates it; nothing is asked yet. */
  constructor(p: QuestionPorts) {
    this.p = p;
  }

  /** Says that this tab has a question open. */
  get isHere(): boolean {
    return this.isAsking;
  }
  /** Says that the request under way has taken note of what it gives up, in the place of any older note. */
  get hasNoted(): boolean {
    return this.isNoted;
  }
  /** Says that a request is on its way now. */
  get isUnderWay(): boolean {
    return this.isEntering;
  }

  /** Sends the one request that can change who is here; see `App.enter`. */
  async enter<R extends Entry>(ask: () => Promise<R>, givenUp: readonly string[]): Promise<R> {
    if (this.isEntering) throw new AppError('busy');
    this.isEntering = true;
    this.isAsking = true;
    this.hasLeft = false;
    this.keepQuestion?.();
    this.p.stop();
    const letGo = this.p.hold('session');
    let hasEntered = false;
    try {
      this.endQuestion ??=
        (await lockWithin(ASKING, 1_000, this.p.limit)) ?? ((): void => undefined);
      return await this.p.work(async (before) => {
        const answer = await this.ask(ask, givenUp);
        if (answer.ok) {
          hasEntered = true;
          await this.p.welcome(before);
        }
        const isOpen = !answer.ok && (await this.p.look()).meta.asked;
        if (!isOpen || this.hasLeft) this.close();
        else this.keepQuestion = this.p.after(PLACE, () => this.leave());
        return answer;
      });
    } catch (error) {
      this.close();
      // The request may have left before it broke, so a round asks at once who is here.
      this.hasLeft = true;
      this.p.left();
      throw error;
    } finally {
      letGo();
      this.isEntering = false;
      this.isNoted = false;
      if (!this.isAsking) this.p.goOn(hasEntered || this.hasLeft);
    }
  }

  /** Asks the server who is here, because the person left the screen on which a request had no answer. */
  leave(): void {
    this.hasLeft = true;
    if (!this.isAsking || this.isEntering) return;
    this.close();
    this.p.left();
    this.p.goOn(true);
  }

  /** Ends the question of this tab because another one had an answer, unless a request is on its way. */
  endByOther(): void {
    if (!this.isAsking || this.isEntering) return;
    this.close();
    this.p.goOn(true);
  }

  /** Ends the question of who is here: people may type, and rounds may start. */
  close(): void {
    this.endQuestion?.();
    this.endQuestion = null;
    this.keepQuestion?.();
    this.keepQuestion = null;
    this.isAsking = false;
  }

  /** Takes note of what the store says: whether the client has something to ask still. */
  note(isAsked: boolean): void {
    this.heedsSince = isAsked ? (this.heedsSince ?? this.p.clock.now()) : null;
  }

  /** Says whether this tab asks who is here, or another one does and nobody has had an answer yet. */
  async isOpen(): Promise<boolean> {
    if (this.isAsking) return true;
    if (!(await isHeld(ASKING)) || !(await this.p.asked())) {
      this.heedsSince = null;
      return false;
    }
    const now = this.p.clock.now();
    this.heedsSince ??= now;
    // A clock that was set back since says nothing.
    return now >= this.heedsSince && now - this.heedsSince < HEED;
  }

  /** Sends what can change who is here, and has it stored who is. */
  private async ask<R extends Entry>(
    ask: () => Promise<R>,
    givenUp: readonly string[],
  ): Promise<R> {
    const held: { answer?: R } = {};
    let hasFailed = false;
    try {
      await this.p.client().changeWho(async () => {
        const takeBack = await this.p.gives(givenUp);
        this.isNoted = true;
        const answer = await ask().catch((error: unknown) => {
          hasFailed = true;
          throw error;
        });
        held.answer = answer;
        if (answer.ok) {
          this.p.came();
          return answer.body;
        }
        if (LOST.includes(answer.code)) return undefined;
        takeBack();
        return 'refused';
      });
    } catch (error) {
      if (!hasFailed) this.p.failed(error);
      throw error;
    }
    return held.answer as R;
  }
}
