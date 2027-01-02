import page from './fixtures/page.html?url';

/** The window of a frame, with what the shell's own scripts put on it. */
export type Frame = Window & typeof globalThis;

const open = new Set<HTMLIFrameElement>();

/** Opens an empty page of its own, at an address that ends in the given text. */
export async function openFrame(end = ''): Promise<Frame> {
  const frame = document.createElement('iframe');
  open.add(frame);
  const loaded = new Promise((done) => frame.addEventListener('load', done, { once: true }));
  frame.src = `${page}${end}`;
  document.body.append(frame);
  await loaded;
  const { contentWindow } = frame;
  if (contentWindow === null) throw new Error('the frame has no window');
  return contentWindow as Frame;
}

/** Runs a script in a page as the shell does, by its address. */
export async function runScript(frame: Frame, address: string): Promise<void> {
  const script = frame.document.createElement('script');
  const loaded = new Promise((done, fail) => {
    script.addEventListener('load', done, { once: true });
    script.addEventListener('error', fail, { once: true });
  });
  script.src = address;
  frame.document.head.append(script);
  await loaded;
}

/** Closes every page that is open. */
export function closeFrames(): void {
  for (const frame of open) frame.remove();
  open.clear();
}
