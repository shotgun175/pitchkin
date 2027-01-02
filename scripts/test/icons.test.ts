import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TOKENS } from '../../apps/web/src/lib/ui/tokens.ts';
import { PICTURES } from '../icons.mjs';

const STATIC = 'apps/web/static';
const read = (path: string): string => readFileSync(path, 'utf8');
/** Reads the paths of an SVG: the color of each and its shape. */
const paths = (name: string): { fill: string; d: string }[] =>
  [...read(`assets/icon/${name}`).matchAll(/<path fill="([^"]+)" d="([^"]+)"\/>/g)].map(
    ([, fill = '', d = '']) => ({ fill, d }),
  );
/** Reads the head of a PNG and the names of its parts. */
function readPng(path: string) {
  const file = readFileSync(path);
  expect(file.subarray(0, 8).toString('latin1')).toBe('\x89PNG\r\n\x1a\n');
  const parts: string[] = [];
  for (let at = 8; at < file.length; at += file.readUInt32BE(at) + 12)
    parts.push(file.toString('latin1', at + 4, at + 8));
  // 2 is red, green and blue; 4 and 6 have an alpha channel too, and tRNS makes one color see-through.
  return { width: file.readUInt32BE(16), height: file.readUInt32BE(20), kind: file[25], parts };
}

describe('the mark', () => {
  it('for light surfaces has the shapes of the white one, and another P', () => {
    const [white, light] = [paths('pitchkin-mark.svg'), paths('pitchkin-mark-light.svg')];
    expect(white).toHaveLength(5);
    expect(light.map(({ d }) => d)).toEqual(white.map(({ d }) => d));
    expect(white.slice(0, 2).map(({ fill }) => fill)).toEqual(['#FFFFFF', '#EDF2F7']);
    expect(light.slice(0, 2).map(({ fill }) => fill)).toEqual(['#145386', '#0B3B6C']);
    expect(light.slice(2)).toEqual(white.slice(2));
    const plain = (name: string): string =>
      read(`assets/icon/${name}`).replace(/fill="[^"]+"/g, '');
    expect(plain('pitchkin-mark-light.svg')).toBe(plain('pitchkin-mark.svg'));
  });

  it('is drawn in the app with the colors of the two files', () => {
    const { mark, markEdge, slice, sliceLight, sliceDark } = TOKENS;
    const colors = [mark, markEdge, slice, sliceLight, sliceDark];
    expect(colors.map(({ light }) => light)).toEqual(
      paths('pitchkin-mark-light.svg').map(({ fill }) => fill),
    );
    expect(colors.map(({ dark }) => dark)).toEqual(
      paths('pitchkin-mark.svg').map(({ fill }) => fill),
    );
  });
});

describe('the icons', () => {
  it('have their sizes, and nothing to see through', () => {
    const sizes = Object.fromEntries(
      Object.keys(PICTURES).map((name) => {
        const { width, height, kind, parts } = readPng(join(STATIC, 'icons', name));
        expect(kind, name).toBe(2);
        expect(parts, name).not.toContain('tRNS');
        expect(parts.at(-1), name).toBe('IEND');
        return [name, [width, height]];
      }),
    );
    expect(sizes).toEqual({
      'icon-192.png': [192, 192],
      'icon-512.png': [512, 512],
      'icon-maskable-512.png': [512, 512],
      'apple-touch-icon.png': [180, 180],
    });
  });

  it('are the pictures that npm run icons makes and the master as it is, and no others', () => {
    expect(readdirSync(join(STATIC, 'icons')).sort()).toEqual(
      [...Object.keys(PICTURES), 'favicon.svg'].sort(),
    );
    expect(read(join(STATIC, 'icons', 'favicon.svg'))).toBe(read('assets/icon/pitchkin-icon.svg'));
  });

  it('carry the license of the name and the icon', () => {
    const blocks = read('REUSE.toml')
      .split('[[annotations]]')
      .filter((block) => block.includes('LicenseRef-Pitchkin-Brand'))
      .map((block) => [/^path = "([^"]+)"$/m.exec(block)?.[1], block.replace(/^path.*$/m, '')]);
    expect(blocks.map(([path]) => path)).toEqual(['assets/icon/**', `${STATIC}/icons/**`]);
    expect(blocks[1]?.[1]?.trim().split('\n').slice(0, 3)).toEqual(
      blocks[0]?.[1]?.trim().split('\n').slice(0, 3),
    );
    expect(read('THIRD_PARTY_NOTICES.md')).toContain(`${STATIC}/icons/`);
  });
});

describe('the manifest', () => {
  it('starts at the first page, as an app of its own, in the colors of the app', () => {
    const manifest: unknown = JSON.parse(read(join(STATIC, 'manifest.webmanifest')));
    const picture = (name: string, size: number, purpose: string) => ({
      src: `/icons/${name}`,
      sizes: `${size}x${size}`,
      type: 'image/png',
      purpose,
    });
    expect(manifest).toEqual({
      name: 'Pitchkin',
      short_name: 'Pitchkin',
      description: 'Share costs with friends.',
      lang: 'en',
      id: '/',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: TOKENS.bg.light,
      theme_color: TOKENS.bg.light,
      icons: [
        picture('icon-192.png', 192, 'any'),
        picture('icon-512.png', 512, 'any'),
        picture('icon-maskable-512.png', 512, 'maskable'),
      ],
    });
  });

  it('and the page name files that are there', () => {
    const { icons } = JSON.parse(read(join(STATIC, 'manifest.webmanifest'))) as {
      icons: { src: string; sizes: string }[];
    };
    for (const { src, sizes } of icons) {
      const { width, height } = readPng(join(STATIC, src));
      expect(`${width}x${height}`, src).toBe(sizes);
    }
    const links = [...read('apps/web/src/app.html').matchAll(/<link [^>]*href="([^"]+)"/g)];
    expect(links.map(([, path]) => path)).toEqual(
      expect.arrayContaining([
        '/manifest.webmanifest',
        '/icons/favicon.svg',
        '/icons/apple-touch-icon.png',
      ]),
    );
    for (const [, path = ''] of links) expect(existsSync(join(STATIC, path)), path).toBe(true);
  });
});
