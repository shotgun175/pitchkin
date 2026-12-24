import { describe, expect, it, vi } from 'vitest';
import { ERROR_STATUS, type ErrorCode } from '@pitchkin/engine';
import { isLost, refusal, type Api } from '../../../src/lib/auth/api';
import { codesSeen, unseenCodes, whileUnseen } from '../../../src/lib/auth/codes';
import { errorKey } from '../../../src/lib/auth/errors';
import { FakeSettings } from './fakes';

const ALL = [
  ...(Object.keys(ERROR_STATUS) as ErrorCode[]),
  ...(['offline', 'blocked', 'signing_out'] as const),
];

const MINE = { by: 'password', invite: 'invite-1' } as const;

describe('a sign-up that is on its way', () => {
  it('has noted that its codes were not seen', async () => {
    const settings = new FakeSettings();
    const good: Api<string> = { ok: true, body: 'codes' };
    const answer = await whileUnseen(settings, MINE, () => {
      expect(settings.now.codesUnseen).toEqual([MINE]);
      return Promise.resolve(good);
    });
    expect(answer).toEqual(good);
    // Until the person has seen them, which the screen knows.
    expect(settings.now.codesUnseen).toEqual([MINE]);
  });

  it.each(ALL)('takes that back after %s only when nothing was made', async (code) => {
    const settings = new FakeSettings();
    await whileUnseen(settings, MINE, () => Promise.resolve(refusal(code)));
    expect(settings.now.codesUnseen).toEqual(isLost(code) ? [MINE] : []);
  });

  it('leaves the note of an earlier one, whose answer was lost', async () => {
    const settings = new FakeSettings({ codesUnseen: [MINE] });
    await whileUnseen(settings, MINE, () => Promise.resolve(refusal('invite_invalid')));
    expect(settings.now.codesUnseen).toEqual([MINE]);
  });

  it('leaves the notes of others', async () => {
    const other = { by: 'password', invite: 'invite-2' } as const;
    const settings = new FakeSettings({ codesUnseen: [other] });
    await whileUnseen(settings, MINE, () => Promise.resolve(refusal('offline')));
    expect(settings.now.codesUnseen).toEqual([other, MINE]);
    await codesSeen(settings, MINE);
    expect(settings.now.codesUnseen).toEqual([other]);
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
  const OTHER = { by: 'passkey', invite: 'invite-1' } as const;

  it('are told of once, to who came in the way that the sign-up gave them', async () => {
    const settings = new FakeSettings({ codesUnseen: [OTHER, MINE] });
    expect((await unseenCodes(settings, 'passkey'))?.key).toBe(errorKey('codes_unseen_passkey'));
    // Somebody else on this phone hears it still.
    expect(await unseenCodes(settings, 'passkey')).toBeNull();
    expect((await unseenCodes(settings, 'password'))?.key).toBe(errorKey('codes_unseen_password'));
    expect(settings.now.codesUnseen).toEqual([]);
    expect(await unseenCodes(settings, 'password')).toBeNull();
  });

  it('are told of on a phone that is signed in, by the last sign-up', async () => {
    const settings = new FakeSettings({ codesUnseen: [OTHER, MINE] });
    expect((await unseenCodes(settings))?.key).toBe(errorKey('codes_unseen_password'));
    expect(settings.now.codesUnseen).toEqual([]);
    expect(await unseenCodes(settings)).toBeNull();
  });
});
