// npm run dev:account: makes an account on this computer, for trying things out while npm run dev runs. It
// does what a new person does: a login with a verified address, an invite, a sign-up.
//
// The emulator forgets its logins when it stops, so an account of an earlier run cannot sign in with its
// password again; its recovery codes still work.
import { createHash, randomBytes } from 'node:crypto';
import { isMain } from './lib/cli.mjs';
import { d1Execute, runSql } from './lib/wrangler.mjs';

/** @typedef {import('./lib/wrangler.mjs').Execute} Execute */
/** @typedef {(url: string, init: RequestInit) => Promise<Response>} Send */

const EMULATOR = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/';
const WORKER = 'http://localhost:8787';
/** The address the app has here, which the Worker expects every request to come from. */
const ORIGIN = 'http://localhost:5173';
const DATABASE = 'pitchkin-ledger';

const READ = "SELECT value FROM meta WHERE key = 'environment';\n";
/** An invite needs an account that made it. It is good for an hour. */
const INVITE = `INSERT OR IGNORE INTO accounts (id, display_name, role, status, session_epoch, created_at, updated_at)
VALUES ('00000000-0000-7000-8000-000000000001', 'Local inviter', 'member', 'active', 1, 1000 * unixepoch(), 1000 * unixepoch());
INSERT INTO invites (id, secret_hash, created_by, created_at, expires_at)
VALUES ('<id>', X'<hash>', '00000000-0000-7000-8000-000000000001', 1000 * unixepoch(), 1000 * (unixepoch() + 3600));
`;

/**
 * Sends JSON to one of the two servers.
 *
 * @param {Send} send Sends a request.
 * @param {string} who The server, for a message.
 * @param {string} url The address.
 * @param {object} body What to send.
 * @param {Record<string, string>} [headers] More headers.
 * @returns {Promise<any>} The JSON of the answer.
 * @throws {Error} When the server does not answer, or refuses.
 */
async function post(send, who, url, body, headers = {}) {
  const init = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  };
  const answer = await send(url, init).catch(() => {
    throw new Error(`${who} does not answer. Run npm run dev in another terminal first.`);
  });
  const data = await answer.json().catch(() => ({}));
  if (!answer.ok) {
    const code = typeof data?.code === 'string' ? ` (${data.code})` : '';
    throw new Error(`${who} answered ${answer.status}${code}.`);
  }
  return data;
}

/**
 * Makes a login with a verified address in the emulator.
 *
 * @param {Send} send Sends a request.
 * @returns {Promise<{ email: string, password: string, idToken: string }>} The login and its token.
 */
export async function makeLogin(send) {
  const who = 'The sign-in emulator';
  const email = `robin-${randomBytes(4).toString('hex')}@example.com`;
  const password = randomBytes(12).toString('base64url');
  const login = { email, password, returnSecureToken: true };
  const { localId } = await post(send, who, `${EMULATOR}accounts:signUp?key=local`, login);
  await post(
    send,
    who,
    `${EMULATOR}projects/demo-pitchkin/accounts:update`,
    { localId, emailVerified: true },
    // The emulator takes this word for its administrator.
    { Authorization: 'Bearer owner' },
  );
  const url = `${EMULATOR}accounts:signInWithPassword?key=local`;
  const { idToken } = await post(send, who, url, login);
  return { email, password, idToken };
}

/**
 * Runs the command.
 *
 * @param {string[]} args The arguments of the command.
 * @param {{ send?: Send, execute?: Execute, print?: (line: string) => void }} [parts] What a test puts in
 *   the place of the servers, wrangler and the terminal.
 * @returns {Promise<number>} The exit code.
 */
export async function main(args, parts = {}) {
  const { send = fetch, execute = d1Execute, print = (line) => console.log(line) } = parts;
  if (args.length > 0) {
    print('Usage: npm run dev:account');
    return 2;
  }
  /** @param {string} sql */
  const run = (sql) => runSql(sql, (file) => execute('local', DATABASE, file));
  try {
    const [mark] = await run(READ).catch(() => []);
    if (mark?.['value'] !== 'dev')
      throw new Error('The local database is not ready. Run: npm run db:local');
    const { email, password, idToken } = await makeLogin(send);
    const invite = {
      id: randomBytes(16).toString('base64url'),
      secret: randomBytes(32).toString('base64url'),
    };
    const hash = createHash('sha256').update(invite.secret).digest('hex');
    await run(INVITE.replace('<id>', invite.id).replace('<hash>', hash));
    const { codes } = await post(
      send,
      'The Worker',
      `${WORKER}/api/auth/signup`,
      { invite, idToken, displayName: 'Robin', locale: 'en' },
      { Origin: ORIGIN },
    );
    print('Signed up and signed in as Robin.');
    print(`Email: ${email}`);
    print(`Password: ${password}`);
    print(`Recovery codes: ${codes.join(' ')}`);
    return 0;
  } catch (error) {
    print(error instanceof Error ? error.message : 'It failed.');
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
