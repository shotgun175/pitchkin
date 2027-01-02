import { env } from 'cloudflare:workers';
import { SettingsService } from '@simplewebauthn/server';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseConfig } from '../../src/env';
import { passkeyLibrary } from '../../src/ports/passkeys';
import { Authenticator, type AnswerOptions } from '../helpers/authenticator';

const passkeys = passkeyLibrary(parseConfig(env));
const challenge = 'AAAA';
/** Has the answer to a registration checked. */
async function register(o: Partial<AnswerOptions>): Promise<unknown> {
  const phone = await Authenticator.create();
  const response = await phone.register({ challenge, ...o });
  return passkeys.verifyRegistration({ response, challenge });
}

/** The library asks this for the certificates of every attestation, before it reads the attestation. */
const asked = vi.spyOn(SettingsService, 'getRootCertificates');
beforeEach(() => void asked.mockClear());
afterAll(() => asked.mockRestore());

describe('the certificates of an attestation', () => {
  it.each<Partial<AnswerOptions>>([
    { fmt: 'packed', statement: 'x5c' },
    { fmt: 'fido-u2f', statement: 'x5c' },
    { fmt: 'apple', statement: 'x5c' },
    { fmt: 'tpm' },
    { fmt: 'android-key' },
    { fmt: 'android-safetynet' },
  ])('never reach the library, which would follow them: %j', async (o) => {
    expect(await register(o)).toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });

  it.each<Partial<AnswerOptions>>([{}, { fmt: 'packed', statement: 'own' }])(
    'are not in what does reach it: %j',
    async (o) => {
      expect(await register(o)).not.toBeNull();
      expect(asked).toHaveBeenCalledTimes(1);
    },
  );
});
