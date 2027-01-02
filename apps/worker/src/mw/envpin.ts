import { HOT_STATEMENTS } from '@pitchkin/db';
import { serverSubkey } from '../auth/keys';
import type { Deps } from '../deps';
import { hostOf, type Config } from '../env';

/** The oldest schema of the ledger this code can run on. */
const REQUIRED_SCHEMA = 1;

/** The settings that passed the check in this isolate. */
const pinned = new WeakSet<Config>();

/** Says whether the server key can be used. */
async function hasKey({ serverKey }: Config): Promise<boolean> {
  try {
    await serverSubkey(serverKey, 'challenge');
    return true;
  } catch {
    return false;
  }
}

/** Says whether the settings are complete, before the database is asked. */
async function complete(config: Config): Promise<boolean> {
  const { environment, firebaseApiKey, vapidPublicKey } = config;
  if (environment !== 'dev' && (firebaseApiKey === '' || vapidPublicKey === '')) return false;
  if (hostOf(config) === null || !(await hasKey(config))) return false;
  return [config.pushPerRun, config.capResetDay, config.capScale].every(Number.isSafeInteger);
}

/** Says whether the ledger is the one of this environment, with a schema this code knows. */
async function matches({ env, db }: Pick<Deps, 'env' | 'db'>): Promise<boolean> {
  const expected = {
    environment: env.environment,
    firebase_issuer: `https://securetoken.google.com/${env.firebaseProjectId}`,
    app_origin: env.appOrigin,
  };
  const keys = JSON.stringify([...Object.keys(expected), 'schema_version']);
  const rows = await db.all<{ key: string; value: string }>(HOT_STATEMENTS.metaRead, keys);
  const meta = new Map(rows.map(({ key, value }) => [key, value]));
  const schema = Number(meta.get('schema_version') ?? Number.NaN);
  return (
    schema >= REQUIRED_SCHEMA &&
    Object.entries(expected).every(([key, value]) => meta.get(key) === value)
  );
}

/** Says whether the environment pin has passed for these settings. */
export function isPinned(config: Config): boolean {
  return pinned.has(config);
}

/**
 * Checks that the code, its settings and its database belong together, so that a wrong binding can
 * neither read nor write another environment's data. Only a success is remembered: a database that is
 * put right serves the next request.
 */
export async function pinEnvironment(deps: Pick<Deps, 'env' | 'db'>): Promise<boolean> {
  if (isPinned(deps.env)) return true;
  if (!(await complete(deps.env)) || !(await matches(deps))) return false;
  pinned.add(deps.env);
  return true;
}
