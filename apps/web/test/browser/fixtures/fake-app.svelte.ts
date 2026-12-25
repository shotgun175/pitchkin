import type { UpdateApp } from '../../../src/lib/app/update.svelte';

/** An app that says what a test wants it to say. */
export class FakeApp implements UpdateApp {
  phase = $state<UpdateApp['phase']>('ready');
  last = $state.raw<UpdateApp['last']>({ status: 'done' });
  unsent = $state({ waiting: 0 });
}
