import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { headersFor, readHeaders } from '../../e2e/assets.ts';
import { preview } from '../app-preview.mjs';

const RULES = `/*
  Cache-Control: no-cache
  X-Frame-Options: DENY
  Vary: a
/_app/immutable/*
  ! Cache-Control
  Cache-Control: public, max-age=31536000, immutable
  Vary: b
# a comment
/robots.txt
  Content-Type: text/plain; charset=utf-8
`;

describe('the rules of a _headers file', () => {
  const rules = readHeaders(RULES);

  it('gives every path the headers of each rule that matches', () => {
    expect(headersFor(rules, '/g/x')).toEqual({
      'cache-control': 'no-cache',
      'x-frame-options': 'DENY',
      vary: 'a',
    });
    expect(headersFor(rules, '/robots.txt')['content-type']).toBe('text/plain; charset=utf-8');
    expect(headersFor(rules, '/robots.txt.old')['content-type']).toBeUndefined();
  });

  it('takes a header away with !, and joins two rules that both set one', () => {
    expect(headersFor(rules, '/_app/immutable/a.js')).toEqual({
      'cache-control': 'public, max-age=31536000, immutable',
      'x-frame-options': 'DENY',
      vary: 'a, b',
    });
  });
});

describe('the preview of a build', () => {
  let folder = '';
  let server: Awaited<ReturnType<typeof preview>>;
  /** Asks for a path as it is written, which fetch would tidy first. */
  const get = (
    path: string,
  ): Promise<{ status: number; type: string; frame: string; text: string }> =>
    new Promise((done, fail) => {
      const { port } = server.address() as AddressInfo;
      request({ host: 'localhost', port, path }, (answer) => {
        let text = '';
        answer.setEncoding('utf8').on('data', (part: string) => (text += part));
        answer.on('end', () =>
          done({
            status: answer.statusCode ?? 0,
            type: String(answer.headers['content-type']),
            frame: String(answer.headers['x-frame-options']),
            text,
          }),
        );
      })
        .once('error', fail)
        .end();
    });

  beforeAll(async () => {
    folder = join(mkdtempSync(join(tmpdir(), 'pitchkin preview ')), 'build');
    mkdirSync(folder);
    writeFileSync(join(folder, '..', 'private.txt'), 'private');
    writeFileSync(join(folder, '_headers'), RULES);
    writeFileSync(join(folder, 'index.html'), 'the shell');
    writeFileSync(join(folder, 'tt.js'), 'the script');
    server = await preview(folder, 0);
  });
  afterAll(async () => {
    await new Promise((done) => server.close(done));
    rmSync(join(folder, '..'), { recursive: true, force: true });
  });

  it('serves a file with its type and the headers of the rules', async () => {
    expect(await get('/tt.js?x=1')).toEqual({
      status: 200,
      type: 'text/javascript; charset=utf-8',
      frame: 'DENY',
      text: 'the script',
    });
  });

  it('serves the shell for the root and every path without a file', async () => {
    for (const path of ['/', '/g/abc', '/i/abc/', '/_headers'])
      expect(await get(path), path).toMatchObject({
        status: 200,
        type: 'text/html; charset=utf-8',
        text: 'the shell',
      });
  });

  it('never leaves the folder', async () => {
    for (const path of ['/../private.txt', '/%2e%2e/private.txt', '/..%5cprivate.txt', '/%'])
      expect((await get(path)).text, path).not.toContain('private');
  });

  it('answers 404 for the interface, which it does not have', async () => {
    expect((await get('/api/health')).status).toBe(404);
  });
});
