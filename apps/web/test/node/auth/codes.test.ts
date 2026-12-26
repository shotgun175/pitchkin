import { describe, expect, it, vi } from 'vitest';
import { ERROR_STATUS, type ErrorCode, type SessionReply } from '@pitchkin/engine';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { isLost, refusal, type Api } from '../../../src/lib/auth/api';
import {
  claimCodes,
  codesSeen,
  foundOwner,
  mayBeIn,
  otherAsks,
  unseenHeard,
  whileUnseen,
} from '../../../src/lib/auth/codes';
import { unseenCodes } from '../../../src/lib/auth/unseen-codes';
import type { UnseenCodes } from '../../../src/lib/db/settings';
import { errorKey } from '../../../src/lib/auth/errors';
import { FakeSettings } from './fakes';

const ALL = [
  ...(Object.keys(ERROR_STATUS) as ErrorCode[]),
  ...(['offline', 'blocked', 'signing_out'] as const),
];

const HERE: SessionReply = {
  account: { id: 'a', name: 'Ana' },
  fresh: true,
  me: { account: 'a', tag: 't' },
};
const DONE: Api<SessionReply> = { ok: true, body: HERE };
const DAY = 86_400_000;
const MINE: UnseenCodes = {
  by: 'password',
  invite: 'invite-1',
  key: 'uid-1',
  account: null,
  at: TEST_EPOCH,
};
/** The same once somebody knows whose it is. */
const OWNED = { ...MINE, account: 'a' };
const BENS: UnseenCodes = { ...MINE, by: 'passkey', invite: 'invite-2', key: 'passkey-2' };

describe('a sign-up that is on its way', () => {
  it('has noted that its codes were not seen', async () => {
    const settings = new FakeSettings();
    const answer = await whileUnseen(settings, MINE, () => {
      expect(settings.now.codesUnseen).toEqual([MINE]);
      return Promise.resolve(DONE);
    });
    expect(answer).toEqual(DONE);
    // Until the person has seen them, which the screen knows. By now it is known whose they are.
    expect(settings.now).toMatchObject({ codesUnseen: [OWNED], codesAsked: null });
  });

  it.each(ALL)('takes that back after %s only when nothing was made', async (code) => {
    const settings = new FakeSettings();
    await whileUnseen(settings, MINE, () => Promise.resolve(refusal(code)));
    expect(settings.now.codesUnseen).toEqual(isLost(code) ? [MINE] : []);
  });

  it('takes that back only after what proves for its kind that nothing was made', async () => {
    const isNone = (code: string): boolean => code === 'busy';
    for (const code of ALL) {
      const settings = new FakeSettings();
      await whileUnseen(settings, MINE, () => Promise.resolve(refusal(code)), isNone);
      expect(settings.now.codesUnseen, code).toEqual(code === 'busy' ? [] : [MINE]);
    }
  });

  it('leaves the note of an earlier one, whose answer was lost', async () => {
    const settings = new FakeSettings({ codesUnseen: [MINE] });
    await whileUnseen(settings, MINE, () => Promise.resolve(refusal('invite_invalid')));
    expect(settings.now.codesUnseen).toEqual([MINE]);
  });

  it('leaves the notes of others', async () => {
    const settings = new FakeSettings({ codesUnseen: [BENS] });
    await whileUnseen(settings, MINE, () => Promise.resolve(refusal('offline')));
    expect(settings.now.codesUnseen).toEqual([BENS, MINE]);
    await codesSeen(settings, MINE);
    expect(settings.now.codesUnseen).toEqual([BENS]);
  });

  it('takes the note back when it could not be sent', async () => {
    const settings = new FakeSettings();
    const send = (): Promise<never> => Promise.reject(new Error('no room'));
    await expect(whileUnseen(settings, MINE, send)).rejects.toThrow('no room');
    expect(settings.now.codesUnseen).toEqual([]);
    settings.now.codesUnseen = [MINE];
    await expect(whileUnseen(settings, MINE, send)).rejects.toThrow('no room');
    expect(settings.now.codesUnseen).toEqual([MINE]);
  });

  it('is not sent when the phone cannot note it', async () => {
    const settings = new FakeSettings();
    settings.isFull = true;
    const send = vi.fn(() => Promise.resolve(refusal('busy')));
    await expect(whileUnseen(settings, MINE, send)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it('has a note of its own when it gives the person something else to sign in with', async () => {
    const settings = new FakeSettings({ codesUnseen: [MINE] });
    const next = { ...MINE, key: 'uid-2' };
    await whileUnseen(settings, next, () => Promise.resolve(DONE));
    expect(settings.now.codesUnseen).toEqual([MINE, { ...next, account: 'a' }]);
    // The invite is used up by it, so the other one made nothing.
    await codesSeen(settings, next);
    expect(settings.now.codesUnseen).toEqual([]);
  });

  it('gives its answer also when the phone cannot note whose it is', async () => {
    const settings = new FakeSettings();
    const answer = await whileUnseen(settings, MINE, () => {
      settings.isFull = true;
      return Promise.resolve(DONE);
    });
    expect(answer).toEqual(DONE);
  });

  it('gives its answer also when that does not say whose it is', async () => {
    const answer = { ok: true, body: { codes: ['one'] } } as unknown as Api<SessionReply>;
    expect(await whileUnseen(new FakeSettings(), MINE, () => Promise.resolve(answer))).toBe(answer);
  });

  it('gives its answer also when the phone cannot take the note back', async () => {
    const settings = new FakeSettings();
    const answer = await whileUnseen(settings, MINE, () => {
      settings.isFull = true;
      return Promise.resolve(refusal('busy'));
    });
    expect(answer).toEqual(refusal('busy'));
  });
});

describe('codes that nobody saw', () => {
  it('are told of until the person has heard it, and only to the person they belong to', async () => {
    const settings = new FakeSettings({ codesUnseen: [OWNED, { ...BENS, account: 'b' }] });
    expect(await unseenCodes(settings, 'c', TEST_EPOCH)).toBeNull();
    expect((await unseenCodes(settings, 'a', TEST_EPOCH))?.key).toBe(
      errorKey('codes_unseen_password'),
    );
    // A page that loads again in the first seconds takes nothing along.
    expect(await unseenCodes(settings, 'a', TEST_EPOCH)).not.toBeNull();
    await unseenHeard(settings, 'a');
    expect(await unseenCodes(settings, 'a', TEST_EPOCH)).toBeNull();
    expect((await unseenCodes(settings, 'b', TEST_EPOCH))?.key).toBe(
      errorKey('codes_unseen_passkey'),
    );
    await unseenHeard(settings, 'b');
    expect(settings.now.codesUnseen).toEqual([]);
  });

  it('are kept without a word while nobody knows whose they are', async () => {
    const settings = new FakeSettings({ codesUnseen: [MINE, BENS] });
    expect(await unseenCodes(settings, 'a', TEST_EPOCH)).toBeNull();
    expect(settings.now.codesUnseen).toEqual([MINE, BENS]);
    // Ana signs in with what the sign-up gave her, and Ben has not come yet.
    await foundOwner(() => settings, MINE.key, HERE);
    expect(settings.now.codesUnseen).toEqual([OWNED, BENS]);
    expect((await unseenCodes(settings, 'a', TEST_EPOCH))?.key).toBe(
      errorKey('codes_unseen_password'),
    );
    await unseenHeard(settings, 'a');
    expect(settings.now.codesUnseen).toEqual([BENS]);
  });

  it('are forgotten without a word when the invite has run out', async () => {
    const settings = new FakeSettings({ codesUnseen: [OWNED, BENS] });
    expect(await unseenCodes(settings, 'c', TEST_EPOCH + 14 * DAY - 1)).toBeNull();
    expect(settings.now.codesUnseen).toEqual([OWNED, BENS]);
    expect(await unseenCodes(settings, 'a', TEST_EPOCH + 14 * DAY)).toBeNull();
    expect(settings.now.codesUnseen).toEqual([]);
  });

  it("are in nobody's way when the phone cannot note whose they are", async () => {
    const settings = new FakeSettings({ codesUnseen: [MINE] });
    settings.isFull = true;
    await foundOwner(() => settings, MINE.key, HERE);
    const gone = (): never => {
      throw new Error('not_ready');
    };
    await foundOwner(gone, MINE.key, HERE);
    expect(settings.now.codesUnseen).toEqual([MINE]);
  });
});

describe('an account that turns up after an answer was lost', () => {
  const lose = async (
    settings: FakeSettings,
    note: UnseenCodes,
    code = 'offline',
  ): Promise<void> => {
    await whileUnseen(settings, note, () => Promise.resolve(refusal(code as 'offline')));
  };
  const claim = (settings: FakeSettings, account: string | null = 'a'): Promise<boolean> =>
    claimCodes(() => settings, { had: null, has: account });

  it('is that of the sign-up, and is told so once', async () => {
    const settings = new FakeSettings({ codesUnseen: [BENS] });
    await lose(settings, MINE);
    expect(await claim(settings)).toBe(true);
    expect(settings.now).toMatchObject({ codesUnseen: [BENS, OWNED], codesAsked: null });
    expect(await claim(settings, 'b')).toBe(false);
    expect(settings.now.codesUnseen).toEqual([BENS, OWNED]);
  });

  it('is that of the last of two with one invite', async () => {
    const settings = new FakeSettings();
    const again = { ...MINE, key: 'uid-2' };
    await lose(settings, MINE);
    await lose(settings, again);
    expect(await claim(settings)).toBe(true);
    expect(settings.now.codesUnseen).toEqual([MINE, { ...again, account: 'a' }]);
  });

  it('is nobody known when there are two sign-ups with two invites, until somebody says who is here', async () => {
    const settings = new FakeSettings();
    await lose(settings, BENS);
    await lose(settings, MINE);
    // Also when the first of them is sent again.
    await lose(settings, BENS);
    expect(await claim(settings)).toBe(false);
    expect(settings.now.codesUnseen).toEqual([BENS, MINE]);
    await lose(settings, MINE);
    expect(await claim(settings)).toBe(true);
  });

  it('is nobody known after another kind of request, but for one that brought nobody', async () => {
    const settings = new FakeSettings();
    await lose(settings, MINE);
    const takeBack = await otherAsks(() => settings);
    await takeBack();
    expect(settings.now.codesAsked).toBe(MINE.key);
    await otherAsks(() => settings);
    expect(await claim(settings)).toBe(false);
    expect(settings.now).toMatchObject({ codesUnseen: [MINE], codesAsked: null });
  });

  it('is not looked for once it is known that nobody came', async () => {
    const settings = new FakeSettings();
    await lose(settings, MINE);
    expect(await claim(settings, null)).toBe(false);
    expect(await claim(settings)).toBe(false);
    expect(settings.now.codesUnseen).toEqual([MINE]);
  });

  it('takes no note from the person whom it belongs to', async () => {
    const settings = new FakeSettings({ codesUnseen: [OWNED] });
    await lose(settings, MINE);
    expect(await claim(settings, 'b')).toBe(false);
    expect(settings.now.codesUnseen).toEqual([OWNED]);
  });

  it('may be that of the sign-up with the same invite only', async () => {
    const settings = new FakeSettings();
    expect(await mayBeIn(settings, MINE.invite)).toBe(false);
    await lose(settings, MINE);
    expect(await mayBeIn(settings, MINE.invite)).toBe(true);
    expect(await mayBeIn(settings, BENS.invite)).toBe(false);
    await otherAsks(() => settings);
    expect(await mayBeIn(settings, MINE.invite)).toBe(false);
  });

  it('is that of nobody here when the phone was signed in before', async () => {
    const settings = new FakeSettings();
    // A passkey keeps its note, because it may open an account all the same.
    const refuse = (note: UnseenCodes): Promise<unknown> =>
      whileUnseen(
        settings,
        note,
        () => Promise.resolve(refusal('already_signed_in')),
        () => false,
      );
    await refuse(BENS);
    expect(settings.now).toMatchObject({ codesUnseen: [BENS], codesAsked: null });
    expect(await mayBeIn(settings, BENS.invite)).toBe(false);
    // It was the first of two tries with this invite that signed the phone in.
    await lose(settings, MINE);
    await refuse({ ...MINE, key: 'passkey-3' });
    expect(await mayBeIn(settings, MINE.invite)).toBe(true);
    expect(await claim(settings)).toBe(true);
    expect(settings.now.codesUnseen).toContainEqual(OWNED);
  });

  it('is not missed when another tab has seen them before the note was written', async () => {
    const settings = new FakeSettings();
    await lose(settings, MINE);
    const seen = { had: 'a', has: 'a' };
    expect(await claimCodes(() => settings, seen)).toBe(false);
    expect(await claim(settings)).toBe(true);
    // What another kind of request left there goes once somebody is known to be in.
    await otherAsks(() => settings);
    await claimCodes(() => settings, seen);
    expect(settings.now.codesAsked).toBeNull();
  });

  it('is that of the first when the second was refused', async () => {
    const settings = new FakeSettings();
    await lose(settings, MINE);
    await lose(settings, BENS, 'busy');
    expect(await claim(settings)).toBe(true);
    expect(settings.now.codesUnseen).toEqual([OWNED]);
  });

  it.each(ALL)(
    'is that of the next sign-up after %s only when that was an answer',
    async (code) => {
      const settings = new FakeSettings();
      // A passkey keeps its note, because it may open an account all the same.
      await whileUnseen(
        settings,
        BENS,
        () => Promise.resolve(refusal(code)),
        () => false,
      );
      expect(settings.now).toMatchObject({
        codesUnseen: [BENS],
        codesAsked: isLost(code) ? BENS.key : null,
      });
      await lose(settings, MINE);
      expect(await claim(settings)).toBe(!isLost(code));
    },
  );

  it('comes in also when the phone can note nothing', async () => {
    const settings = new FakeSettings();
    await lose(settings, MINE);
    settings.isFull = true;
    expect(await claim(settings)).toBe(false);
    await expect((await otherAsks(() => settings))()).resolves.toBeUndefined();
  });
});
