/// <reference lib="dom" />
// Records the passkey answers that the Worker's tests check, with Chromium's virtual authenticator.
// Run by hand, and only when the fixtures must change: node scripts/capture-webauthn.mjs
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { repoRoot } from './lib/git.mjs';

/** The address and the relying party of the Worker's tests; the answers are signed for these. */
const PORT = 5173;
const ORIGIN = `http://localhost:${PORT}`;
const FOLDER = 'apps/worker/test/fixtures/webauthn';
/** Ed25519, ES256, and RS256 for Windows Hello. */
const ALGORITHMS = [-8, -7, -257];

/**
 * Serves a blank page for every address.
 *
 * @returns {Promise<import('node:http').Server>} The server, listening on this computer alone.
 */
function serveBlank() {
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><title>Passkeys</title>');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, 'localhost', () => resolve(server));
  });
}

/**
 * Makes a passkey in the page, as the app does.
 *
 * @param {import('playwright').Page} page The blank page.
 * @param {number} alg The algorithm of its key.
 * @returns {Promise<{ challenge: string, response: unknown }>} The challenge and the answer to it.
 */
async function register(page, alg) {
  const challenge = randomBytes(32).toString('base64url');
  const user = randomBytes(16).toString('base64url');
  /** @type {PublicKeyCredentialCreationOptionsJSON} */
  const asked = {
    challenge,
    rp: { id: 'localhost', name: 'Pitchkin' },
    user: { id: user, name: 'Pitchkin', displayName: 'Pitchkin' },
    pubKeyCredParams: [{ alg, type: 'public-key' }],
    attestation: 'none',
    authenticatorSelection: {
      residentKey: 'required',
      requireResidentKey: true,
      userVerification: 'required',
    },
  };
  const response = await page.evaluate(async (options) => {
    const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(options);
    const made = await navigator.credentials.create({ publicKey });
    return /** @type {PublicKeyCredential} */ (made).toJSON();
  }, asked);
  return { challenge, response };
}

/**
 * Signs in with the one passkey the authenticator holds.
 *
 * @param {import('playwright').Page} page The blank page.
 * @returns {Promise<{ challenge: string, response: unknown }>} The challenge and the answer to it.
 */
async function signIn(page) {
  const challenge = randomBytes(32).toString('base64url');
  /** @type {PublicKeyCredentialRequestOptionsJSON} */
  const asked = {
    challenge,
    rpId: 'localhost',
    allowCredentials: [],
    userVerification: 'required',
  };
  const response = await page.evaluate(async (options) => {
    const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(options);
    const given = await navigator.credentials.get({ publicKey });
    return /** @type {PublicKeyCredential} */ (given).toJSON();
  }, asked);
  return { challenge, response };
}

const folder = join(repoRoot(), FOLDER);
/** @type {(name: string, value: unknown) => void} */
const save = (name, value) => {
  writeFileSync(join(folder, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`);
  console.log(`capture-webauthn: wrote ${FOLDER}/${name}.json`);
};

const server = await serveBlank();
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.goto(ORIGIN);
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('WebAuthn.enable');
  for (const alg of ALGORITHMS) {
    // A new authenticator each time, which holds no other passkey.
    const { authenticatorId } = await devtools.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    save(`registration${alg}`, await register(page, alg));
    if (alg === -7) {
      save('signin-1', await signIn(page));
      save('signin-2', await signIn(page));
    }
    await devtools.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
  }
} finally {
  await browser.close();
  server.close();
}
