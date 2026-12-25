// What the app says of itself to whoever works on it, one short line each. Somebody may paste these lines into
// a public issue, so they hold no name, no address, no link and no secret, and only builds for testing have
// them: nothing but Diagnostics.svelte takes them from here.
import type { App } from './app.svelte';
import { askVersion } from './update.svelte';
import { leftovers } from './wipe';

/** What the lines need of the app. */
export type DiagnosticApp = Pick<App, 'identity' | 'answered' | 'last' | 'pushState'>;

/** What the app and SvelteKit store, by where; `wipe.ts` gives the lines. */
const OURS = [
  /^database:pitchkin$/,
  /^cache:(?:shell-[\w.-]{1,40}|receipts)$/,
  /^storage:(?:pending_signout|gave_up)$/,
  /^session:(?:updated_at|forced_at|rescued_at|sveltekit:[a-z-]+)$/,
];
/** The shape of the id of a build, as scripts/app-build.mjs holds it. */
const BUILD = /^[\w.-]{1,40}$/;

const yesOrNo = (is: boolean): string => (is ? 'yes' : 'no');

/**
 * Makes the name of something stored safe to show. Whatever is not ours may have any name, also that of a
 * person, so then the line says only where it is. Our worker serves the whole site, whose address goes.
 */
function stored(line: string): string {
  if (/^worker:https?:\/\/[^/]+\/$/.test(line)) return 'worker:/';
  return OURS.some((name) => name.test(line)) ? line : `${/^\w+/.exec(line)?.[0] ?? ''}: hidden`;
}

/** Lists the violations of the content policy by directive. */
function violations(): string[] {
  const counts = Object.entries((window.__pkCsp as Record<string, number> | undefined) ?? {});
  // i18n-lint words: a report for whoever works on the app
  return counts.length === 0 ? ['csp: 0'] : counts.map(([name, n]) => `csp ${name}: ${n}`);
}

/** Gives an answer of the browser, or that there is none, so that one that fails does not hide the others. */
const ask = <T>(question: () => Promise<T>): Promise<T | null> =>
  Promise.resolve()
    .then(question)
    .catch(() => null);

/** Reads all of it anew. */
export async function diagnosticLines(app: DiagnosticApp): Promise<string[]> {
  const { version } = __PK_CONFIG__;
  const [isKept, worker, push, there] = await Promise.all([
    ask(() => navigator.storage.persisted()),
    // Without a worker the server would answer, and that is no news of this phone.
    navigator.serviceWorker?.controller ? askVersion('') : null,
    ask(() => app.pushState()),
    ask(() => leftovers()),
  ]);
  const who = app.identity === null ? 'none' : app.identity.account === null ? 'guest' : 'account';
  // i18n-lint words: a report for whoever works on the app
  const lines = [
    `version: ${version}`,
    `page: ${__PK_BUILD_ID__}`,
    `worker: ${worker !== null && BUILD.test(worker) ? worker : 'none'}`,
    ...violations(),
    `kept: ${isKept === null ? 'unknown' : yesOrNo(isKept)}`,
    `notices: ${push?.permission ?? 'none'}`,
    `notices key: ${push?.fp ?? 'none'}`,
    `server key: ${push?.server?.fp ?? 'none'}`,
    `server has it: ${yesOrNo(push?.server?.subscribed ?? false)}`,
    `session: ${who}`,
    `session answered: ${yesOrNo(app.answered && app.identity !== null)}`,
    `last sync: ${app.last?.status ?? 'none'}`,
    ...(there ?? ['stored: unknown']).map(stored),
  ];
  return lines;
}
