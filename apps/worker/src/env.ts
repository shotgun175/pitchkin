/** The settings of an environment, read once from its vars and secrets. Never log it: it holds the secrets. */
export type Config = {
  environment: string;
  /** The one origin the app and the API answer at. */
  appOrigin: string;
  rpId: string;
  firebaseProjectId: string;
  firebaseApiKey: string;
  vapidPublicKey: string;
  vapidSubject: string;
  pushPerRun: number;
  capResetDay: number;
  /** What every counter's cap is multiplied by; 1 where people use the app. */
  capScale: number;
  minClientVersion: string;
  /** While true, every route but health refuses, so that the database can be worked on. */
  maintenance: boolean;
  cfAccountId: string;
  /** The commit the Worker was built from. */
  build: string;
  serverKey: string;
  vapidPrivateKey: string;
  cfAnalyticsToken: string;
};

/** The host of the app's origin; null when the setting is not exactly an http or https origin. */
export function hostOf({ appOrigin }: Config): string | null {
  if (!/^https?:/.test(appOrigin) || !URL.canParse(appOrigin)) return null;
  const { origin, host } = new URL(appOrigin);
  return origin === appOrigin ? host : null;
}

/** The bindings by name, whatever their values: a var can be missing whatever its type says. */
type Vars = { readonly [Name in keyof Env]?: unknown };

/** Reads the settings. A missing text is empty and a bad number NaN; the environment pin refuses both. */
export function parseConfig(env: Vars): Config {
  const text = (name: keyof Vars): string => {
    const value = env[name];
    return typeof value === 'string' ? value : '';
  };
  const whole = (name: keyof Vars): number =>
    /^\d{1,9}$/.test(text(name)) ? Number.parseInt(text(name), 10) : Number.NaN;
  return {
    environment: text('ENVIRONMENT'),
    appOrigin: text('APP_ORIGIN'),
    rpId: text('RP_ID'),
    firebaseProjectId: text('FIREBASE_PROJECT_ID'),
    firebaseApiKey: text('FIREBASE_API_KEY'),
    vapidPublicKey: text('VAPID_PUBLIC_KEY'),
    vapidSubject: text('VAPID_SUBJECT'),
    pushPerRun: whole('PUSH_PER_RUN'),
    capResetDay: whole('CAP_RESET_DAY'),
    capScale: whole('CAP_SCALE'),
    minClientVersion: text('MIN_CLIENT_VERSION'),
    maintenance: text('MAINTENANCE') === '1',
    cfAccountId: text('CF_ACCOUNT_ID'),
    build: text('BUILD_SHA'),
    serverKey: text('SERVER_KEY'),
    vapidPrivateKey: text('VAPID_PRIVATE_KEY'),
    cfAnalyticsToken: text('CF_ANALYTICS_TOKEN'),
  };
}
