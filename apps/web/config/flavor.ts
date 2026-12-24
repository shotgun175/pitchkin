import manifest from '../../../package.json' with { type: 'json' };

/** Which build of the app this is. */
export type FlavorName = 'production' | 'staging' | 'e2e' | 'dev';

/** What the app is told about where it runs. The base addresses have no slash at the end. */
export type AppConfig = {
  env: 'prod' | 'staging' | 'dev';
  version: string;
  build: string;
  origin: string;
  firebase: { key: string; identity: string; token: string };
};

/** Everything that differs from one build to the next. */
export type Flavor = {
  name: FlavorName;
  outDir: 'build' | 'build-e2e';
  buildId: string;
  config: AppConfig;
  pseudo: boolean;
  diagnostics: boolean;
  killSwitch: boolean;
};

/** The settings of the Worker that the app shares with it, from wrangler.jsonc. */
export type WorkerVars = { ENVIRONMENT: string; APP_ORIGIN: string; FIREBASE_API_KEY: string };

/** What a build is named by. */
export type BuildName = { version: string; build: string; buildId?: string; killSwitch?: boolean };

const IDENTITY = 'identitytoolkit.googleapis.com/v1';
const TOKEN = 'securetoken.googleapis.com/v1';
/** The sign-in emulator, which answers for both of Google's hosts and takes any key. */
const EMULATOR = 'http://127.0.0.1:9099';

/** Reads the name of an environment, which the Worker's settings hold as text. */
function environment(name: string): AppConfig['env'] {
  if (name === 'prod' || name === 'staging' || name === 'dev') return name;
  throw new Error(`wrangler.jsonc has an unknown ENVIRONMENT: ${name}`);
}

/**
 * Puts a flavor together.
 *
 * @param name The flavor.
 * @param vars The settings of its environment.
 * @param made The version, the build and what the command asked for.
 * @returns The flavor.
 */
export function flavorOf(name: FlavorName, vars: WorkerVars, made: BuildName): Flavor {
  const local = name === 'e2e' || name === 'dev';
  const base = local ? `${EMULATOR}/` : 'https://';
  return {
    name,
    // Vite run by hand has the dev flavor, and must never fill the folder that is deployed.
    outDir: local ? 'build-e2e' : 'build',
    buildId: made.buildId ?? `${made.version}-${made.build}`,
    config: {
      env: environment(vars.ENVIRONMENT),
      version: made.version,
      build: made.build,
      origin: vars.APP_ORIGIN.replace(/\/+$/, ''),
      firebase: {
        key: local ? 'demo' : vars.FIREBASE_API_KEY,
        identity: `${base}${IDENTITY}`,
        token: `${base}${TOKEN}`,
      },
    },
    pseudo: name !== 'production',
    diagnostics: name !== 'production',
    killSwitch: made.killSwitch ?? false,
  };
}

/** The dev environment of wrangler.jsonc; a test keeps the two equal. */
const DEV_VARS: WorkerVars = {
  ENVIRONMENT: 'dev',
  APP_ORIGIN: 'http://localhost:5173',
  FIREBASE_API_KEY: '',
};

/**
 * Reads the flavor that scripts/app-build.mjs hands to Vite.
 *
 * @param env The variables of the process; PK_FLAVOR holds the flavor as JSON.
 * @returns That flavor, or the dev flavor when there is none.
 */
export function flavorFrom(env: Record<string, string | undefined>): Flavor {
  const text = env['PK_FLAVOR'];
  if (text === undefined || text === '')
    return flavorOf('dev', DEV_VARS, { version: manifest.version, build: 'dev' });
  return JSON.parse(text) as Flavor;
}

/** The constants that the build writes into the code; src/app.d.ts gives their types. */
export function compileTime(flavor: Flavor): Record<string, string> {
  return {
    __PK_CONFIG__: JSON.stringify(flavor.config),
    __PK_PSEUDO__: JSON.stringify(flavor.pseudo),
    __PK_DIAG__: JSON.stringify(flavor.diagnostics),
    __PK_BUILD_ID__: JSON.stringify(flavor.buildId),
    __PK_FLAVOR__: JSON.stringify(JSON.stringify(flavor)),
  };
}
