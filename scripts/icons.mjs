// Makes the pictures of the app icon out of its master, assets/icon/pitchkin-icon.svg, for the Home Screen
// and the browser. Run npm run icons after a change of the master and commit what it writes. The same
// browser on another system may write other bytes for the same picture, so nothing compares them.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { isMain } from './lib/cli.mjs';
import { ownRoot } from './lib/git.mjs';

/**
 * The pictures and their sizes. The art of the master lies inside the part that every phone shows, so the
 * one that a phone may cut into a shape (maskable) is the same picture.
 *
 * @type {Record<string, number>}
 */
export const PICTURES = {
  'icon-192.png': 192,
  'icon-512.png': 512,
  'icon-maskable-512.png': 512,
  'apple-touch-icon.png': 180,
};

/**
 * Writes the pictures and the icon of the browser tab.
 *
 * @param {string} root The repository root.
 * @returns {Promise<void>}
 */
async function makeIcons(root) {
  const master = join(root, 'assets', 'icon', 'pitchkin-icon.svg');
  const folder = join(root, 'apps', 'web', 'static', 'icons');
  mkdirSync(folder, { recursive: true });
  copyFileSync(master, join(folder, 'favicon.svg'));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    await page.setContent(
      `<!doctype html><style>*{margin:0}svg{display:block;width:100vw;height:100vh}</style>${readFileSync(master, 'utf8')}`,
    );
    for (const [name, size] of Object.entries(PICTURES)) {
      await page.setViewportSize({ width: size, height: size });
      writeFileSync(join(folder, name), await page.screenshot());
    }
  } finally {
    await browser.close();
  }
}

if (isMain(import.meta.url)) {
  await makeIcons(ownRoot());
  console.log(`icons: ${Object.keys(PICTURES).length} pictures and favicon.svg`);
}
