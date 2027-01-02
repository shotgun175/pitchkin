/** What a verified ID token says of a login; the times are in seconds. */
export type IdToken = {
  iss: string;
  sub: string;
  email: string;
  emailVerified: boolean;
  /** When the person typed the password. */
  authTime: number;
  /** When the token was made, which a refresh moves on. */
  iat: number;
};

/** Checks the ID tokens of the sign-in service. */
export interface IdTokenVerifier {
  /** The token when every check passes at this time, in milliseconds; null whatever is wrong. */
  verify(token: string, now: number): Promise<IdToken | null>;
}
