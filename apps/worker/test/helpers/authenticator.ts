import { env } from 'cloudflare:workers';
import { seededRng, TEST_EPOCH } from '@pitchkin/testkit';
import { sha256 } from '../../src/auth/keys';
import { toB64url } from '../../src/ports/b64';
import { ORIGIN } from './request';

/** What a test changes in the answer of a passkey. */
export type AnswerOptions = {
  challenge: string;
  count?: number;
  origin?: string;
  rpId?: string;
  type?: string;
  /** User present is 1 and user verified is 4. */
  flags?: number;
  fmt?: string;
  /** The attestation's statement: none, the passkey's own signature, or a list of certificates. */
  statement?: 'own' | 'x5c';
  /** The challenge that the passkey's own signature is made for, when it is not the one answered. */
  signFor?: string;
};

/** The ids of the passkeys and of whom they are for. */
const rng = seededRng(15);
const newId = (): Uint8Array<ArrayBuffer> => new Uint8Array(rng.fill(new Uint8Array(16)));

const utf8 = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

/** One array of bytes out of several. */
function joined(...parts: ArrayLike<number>[]): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(parts.flatMap((part) => Array.from(part)));
}

/** A whole number as big-endian bytes. */
const bigEndian = (value: number, bytes: number): number[] =>
  Array.from({ length: bytes }, (_, i) => Math.floor(value / 256 ** (bytes - 1 - i)) % 256);

/** A short text in CBOR. */
const cborText = (text: string): number[] => [0x60 + text.length, ...utf8(text)];

/** An authenticator with one Ed25519 passkey, which answers what a test wants to see refused too. */
export class Authenticator {
  private constructor(
    readonly id: string,
    private readonly rawId: Uint8Array<ArrayBuffer>,
    private readonly keys: CryptoKeyPair,
    /** The public key as COSE. */
    readonly publicKey: Uint8Array<ArrayBuffer>,
  ) {}

  /** Makes one with a new key. */
  static async create(): Promise<Authenticator> {
    const keys = (await crypto.subtle.generateKey('Ed25519', true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    const raw = (await crypto.subtle.exportKey('raw', keys.publicKey)) as ArrayBuffer;
    const rawId = newId();
    const cose = joined([0xa4, 1, 1, 3, 0x27, 0x20, 6, 0x21, 0x58, 32], new Uint8Array(raw));
    return new Authenticator(toB64url(rawId), rawId, keys, cose);
  }

  private clientData(o: AnswerOptions, type: string): Uint8Array<ArrayBuffer> {
    const { challenge, origin = ORIGIN } = o;
    return utf8(JSON.stringify({ type: o.type ?? type, challenge, origin, crossOrigin: false }));
  }

  private async head(o: AnswerOptions, extra: number): Promise<Uint8Array<ArrayBuffer>> {
    const flags = (o.flags ?? 5) + extra;
    return joined(await sha256(o.rpId ?? 'localhost'), [flags], bigEndian(o.count ?? 0, 4));
  }

  private envelope(response: object): Record<string, unknown> {
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key',
      clientExtensionResults: {},
      response,
    };
  }

  /** The statement of an attestation, in CBOR. */
  private async statement(o: AnswerOptions, data: Uint8Array): Promise<number[]> {
    if (o.statement === undefined) return [0xa0];
    if (o.statement === 'x5c') return [0xa1, ...cborText('x5c'), 0x81, 0x41, 0];
    const about = this.clientData({ ...o, challenge: o.signFor ?? o.challenge }, 'webauthn.create');
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', about));
    const signed = joined(data, digest);
    const signature = await crypto.subtle.sign('Ed25519', this.keys.privateKey, signed);
    const bytes = new Uint8Array(signature);
    return [0xa2, ...cborText('alg'), 0x27, ...cborText('sig'), 0x58, bytes.length, ...bytes];
  }

  /** The answer to a registration. */
  async register(o: AnswerOptions): Promise<Record<string, unknown>> {
    const id = [...bigEndian(this.rawId.length, 2), ...this.rawId];
    const data = joined(await this.head(o, 0x40), new Uint8Array(16), id, this.publicKey);
    const attestation = joined(
      [0xa3],
      cborText('fmt'),
      cborText(o.fmt ?? 'none'),
      cborText('attStmt'),
      await this.statement(o, data),
      cborText('authData'),
      [0x58, data.length],
      data,
    );
    return this.envelope({
      clientDataJSON: toB64url(this.clientData(o, 'webauthn.create')),
      attestationObject: toB64url(attestation),
      transports: ['internal'],
    });
  }

  /** The answer to a sign-in. */
  async signIn(o: AnswerOptions): Promise<Record<string, unknown>> {
    const client = this.clientData(o, 'webauthn.get');
    const data = await this.head(o, 0);
    const signed = joined(data, new Uint8Array(await crypto.subtle.digest('SHA-256', client)));
    const signature = await crypto.subtle.sign('Ed25519', this.keys.privateKey, signed);
    return this.envelope({
      clientDataJSON: toB64url(client),
      authenticatorData: toB64url(data),
      signature: toB64url(new Uint8Array(signature)),
      userHandle: toB64url(newId()),
    });
  }
}

/** Stores a passkey of an account, as if it had been added a minute ago. */
export async function storePasskey(
  account: string,
  passkey: { id: string; publicKey: Uint8Array; alg?: number },
  count = 0,
): Promise<void> {
  await env.LEDGER.prepare(
    'INSERT INTO passkeys (credential_id, account_id, public_key, alg, sign_count, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)',
  )
    .bind(passkey.id, account, passkey.publicKey, passkey.alg ?? -8, count, TEST_EPOCH - 60_000)
    .run();
}
