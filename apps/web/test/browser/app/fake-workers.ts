/** A service worker as a page sees it. */
export class FakeWorker extends EventTarget {
  state: ServiceWorkerState = 'installing';
  readonly heard: unknown[] = [];
  /** What it does with a message. */
  answer: () => void = () => undefined;

  /** Goes on to its next state, and says so. */
  become(state: ServiceWorkerState): void {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }

  postMessage(message: unknown): void {
    this.heard.push(message);
    queueMicrotask(this.answer);
  }
}

/** The workers of one browser as one page sees them: the one at work, and those that come after it. */
export class FakeWorkers extends EventTarget {
  readonly registration = Object.assign(new EventTarget(), {
    installing: null as FakeWorker | null,
    waiting: null as FakeWorker | null,
    active: null as FakeWorker | null,
    update: (): Promise<void> => {
      this.looks += 1;
      return this.find();
    },
    unregister: (): Promise<boolean> => {
      this.isGone = true;
      return Promise.resolve(true);
    },
  });
  controller: FakeWorker | null = null;
  /** How often the page has asked the browser to look for a newer worker. */
  looks = 0;
  isGone = false;
  /** What the browser finds then. */
  find: () => Promise<void> = () => Promise.resolve();

  /** Creates them, with one at work, by which this page is served or not. */
  constructor(isServed = true) {
    super();
    const first = new FakeWorker();
    first.state = 'activated';
    this.registration.active = first;
    this.controller = isServed ? first : null;
  }

  /** What the browser gives as its service workers. */
  get container(): ServiceWorkerContainer {
    return Object.assign(this, {
      ready: Promise.resolve(this.registration),
    }) as unknown as ServiceWorkerContainer;
  }

  /** The browser has found a newer worker, which loads its files. */
  begin(): FakeWorker {
    const next = new FakeWorker();
    next.answer = () => this.takeOver();
    this.registration.installing = next;
    this.registration.dispatchEvent(new Event('updatefound'));
    return next;
  }

  /** The newer worker has its files, and waits; where it serves no page it does not have to. */
  arrive(): FakeWorker {
    const next = this.registration.installing ?? this.begin();
    this.registration.installing = null;
    this.registration.waiting = next;
    next.become('installed');
    if (this.controller === null) this.takeOver();
    return next;
  }

  /** The newer worker could not get its files. */
  fail(): void {
    const { installing } = this.registration;
    this.registration.installing = null;
    installing?.become('redundant');
  }

  /** The worker that waits takes over, whoever asked it to. */
  takeOver(): void {
    const { registration } = this;
    const next = registration.waiting;
    if (next === null) return;
    registration.waiting = null;
    registration.active?.become('redundant');
    registration.active = next;
    next.become('activating');
    if (this.controller !== null) {
      this.controller = next;
      this.dispatchEvent(new Event('controllerchange'));
    }
    next.become('activated');
  }
}
