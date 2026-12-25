import { vi } from 'vitest';

const bytes = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer;
/** What the server asks of a new passkey, as far as the browser's side reads it. */
export const OPTIONS = {
  ...{ challenge: 'Y2hhbGxlbmdl', rp: { id: 'localhost', name: 'Pitchkin' } },
  ...{ user: { id: 'dXNlcg', name: 'Ana', displayName: 'Ana' }, pubKeyCredParams: [] },
};
/** What the browser gives after a face, a finger or a PIN. */
export const PASSKEY = {
  ...{ id: 'cGFzc2tleQ', rawId: bytes('passkey'), type: 'public-key' },
  authenticatorAttachment: 'platform',
  response: {
    ...{ clientDataJSON: bytes('client'), authenticatorData: bytes('data') },
    ...{ signature: bytes('signed'), userHandle: null, attestationObject: bytes('made') },
    getTransports: () => ['internal'],
  },
  getClientExtensionResults: () => ({}),
};

/** A person who closes the prompt. */
export const closes = (): Promise<never> =>
  Promise.reject(new DOMException('closed', 'NotAllowedError'));

/** A browser with passkeys, whose prompts a test answers. */
export class MadePrompts {
  /** What the next prompt does; the last one stays. */
  answers: ((signal: AbortSignal) => unknown)[] = [() => PASSKEY];
  count = 0;

  constructor() {
    vi.stubGlobal('PublicKeyCredential', () => undefined);
    const create = ({ signal }: { signal: AbortSignal }): Promise<unknown> => {
      this.count += 1;
      const next = this.answers.length > 1 ? this.answers.shift() : this.answers[0];
      return Promise.resolve(next?.(signal));
    };
    Object.defineProperty(navigator, 'credentials', { value: { create }, configurable: true });
  }

  /** Takes the browser its own passkeys back. */
  static end(): void {
    Reflect.deleteProperty(navigator, 'credentials');
  }
}
