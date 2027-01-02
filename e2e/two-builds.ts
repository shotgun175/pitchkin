import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { assetOf, lacksApp } from './assets';
import { askStack, startFront } from './front';
import { ROOT } from './stack';

/**
 * The builds that a site can give: `a` and `b`, two versions of the app; `tt`, which is `b` with another
 * tt.js and nothing else that is new; and `kill`, which takes the offline app off the phone.
 */
export type BuildName = 'a' | 'b' | 'tt' | 'kill';

/** What each of them is called, which the names of the caches show. */
export const BUILD_IDS = { a: 'e2e-a', b: 'e2e-b', tt: 'e2e-tt', kill: 'e2e-kill' } as const;
/** Says which build a page is from. The one that the stack serves has another name on GitHub than here. */
export const buildOf = (page: Page): Promise<string | undefined> =>
  page.evaluate(
    () => /\bversion: "([^"]+)"/.exec([...document.scripts].map((s) => s.text).join())?.[1],
  );
/** What the tt.js of the build `tt` has more than the others. */
export const TT_MARK = '/* another tt.js */';

/** An address at which the app is there in one build after the other, with the real Worker behind it. */
export type Site = {
  origin: string;
  /** From now on the files come from this build, as after a deployment. */
  serve(build: BuildName): void;
  stop(): void;
};

/** Gives the folders of the two builds. `npm run build:e2e` makes them. */
export function twoBuilds(): { a: string; b: string; kill: string } {
  const web = join(ROOT, 'apps', 'web');
  const folders = {
    a: join(web, 'build-e2e'),
    b: join(web, 'build-e2e-b'),
    kill: join(web, 'build-e2e-kill'),
  };
  for (const folder of Object.values(folders)) {
    const lacks = lacksApp(ROOT, folder);
    if (lacks !== null) throw new Error(lacks);
  }
  return folders;
}

const hashOf = (text: string | Buffer, as: 'hex' | 'base64'): string =>
  createHash('sha256').update(text).digest(as);

/**
 * Turns the files of `b` into those of a version that differs in tt.js alone: that file, the hash of it that
 * the service worker holds, and the name of the build. The hashed files keep their names, as they would in a
 * build whose code is the same.
 */
function withOtherTt(folder: string): (path: string, body: Buffer) => Buffer {
  const old = assetOf(folder, '/tt.js').body;
  const tt = Buffer.concat([old, Buffer.from(`\n${TT_MARK}\n`)]);
  const renamed = (text: string): string => text.replaceAll(BUILD_IDS.b, BUILD_IDS.tt);
  return (path, body) => {
    if (path === '/tt.js') return tt;
    const text = body.toString('utf8');
    if (path === '/service-worker.js')
      return Buffer.from(renamed(text).replace(hashOf(old, 'hex'), hashOf(tt, 'hex')));
    if (!text.includes(BUILD_IDS.b)) return body;
    // The content policy names the one script inside the page by its hash.
    const [, script = ''] = /<script>([^]*?)<\/script>/.exec(text) ?? [];
    return Buffer.from(
      renamed(text).replace(hashOf(script, 'base64'), hashOf(renamed(script), 'base64')),
    );
  };
}

/** Starts a site with the build `a`. */
export async function startSite(): Promise<Site> {
  const folders = twoBuilds();
  const otherTt = withOtherTt(folders.b);
  let build: BuildName = 'a';
  const { origin, stop } = await startFront(async (request, body) => {
    const path = (request.url ?? '/').replace(/[?#].*$/s, '');
    if (path.startsWith('/api/')) return askStack(request, body);
    const file = assetOf(folders[build === 'tt' ? 'b' : build], path);
    return {
      status: 200,
      headers: file.headers,
      body: build === 'tt' ? otherTt(path, file.body) : file.body,
    };
  });
  return { origin, stop, serve: (next) => void (build = next) };
}
