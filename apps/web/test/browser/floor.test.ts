import { afterEach, describe, expect, it, vi } from 'vitest';
import floor from '../../static/floor.js?url';
import { closeFrames, openFrame, runScript } from './frame';

afterEach(closeFrames);

describe('floor.js', () => {
  it('tells an old phone to update, and takes the secret out of the address', async () => {
    const frame = await openFrame('?a=1#secret');
    expect(Reflect.deleteProperty(frame, 'CompressionStream')).toBe(true);
    const entries = frame.history.length;
    await runScript(frame, floor);
    expect(frame.__pkFloor).toBe(false);
    expect(frame.document.querySelector('h1')?.textContent).toBe('Please update your phone');
    expect(frame.document.body.children).toHaveLength(1);
    expect(frame.document.body.textContent).not.toContain('The page');
    expect(frame.location.href).not.toContain('secret');
    expect(frame.location.search).toBe('?a=1');
    expect(frame.history.length).toBe(entries);
  });

  it('says that storage is blocked, also at an address that looks like another site', async () => {
    const frame = await openFrame();
    Object.defineProperty(frame, 'indexedDB', { value: undefined });
    frame.history.replaceState(null, '', `${frame.location.origin}//evil.example/x#secret`);
    await runScript(frame, floor);
    expect(frame.document.querySelector('h1')?.textContent).toBe(
      "Pitchkin can't store anything here",
    );
    expect(frame.location.href).toBe(`${location.origin}//evil.example/x`);
  });

  it('lets no worker be registered, which the page asks for by itself later', async () => {
    const frame = await openFrame();
    const { serviceWorker } = frame.navigator;
    const ask = vi
      .spyOn(frame.ServiceWorkerContainer.prototype, 'register')
      .mockRejectedValue(new Error('it was asked'));
    Reflect.deleteProperty(frame, 'CompressionStream');
    await runScript(frame, floor);
    void serviceWorker.register('/service-worker.js');
    expect(ask).not.toHaveBeenCalled();
  });

  it('changes nothing on a phone of today, whose app still reads the secret', async () => {
    const frame = await openFrame('?a=1#secret');
    const before = frame.document.body.innerHTML;
    await runScript(frame, floor);
    expect('__pkFloor' in frame).toBe(false);
    expect(frame.document.body.innerHTML).toBe(before);
    expect(frame.location.hash).toBe('#secret');
    expect(Object.hasOwn(frame.navigator.serviceWorker, 'register')).toBe(false);
  });
});
